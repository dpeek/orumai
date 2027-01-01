import { expect, it } from "@effect/vitest";
import { goalTaskLimit } from "./decisions-contract.ts";
import type {
  Decision,
  DecisionsSnapshot,
  Goal,
} from "./decisions-contract.ts";
import { decisionsHref } from "./decisions-route.ts";
import { workspaceRouteFor } from "./workspace-route.ts";
import {
  Message as M,
  type Model,
  canDraftTaskAfterAnswer,
  draftTaskAfterAnswer,
  initial,
  update,
  dirty,
  discardsDraft,
  location,
  needsCount,
  selectedDecision,
  visibleDecisions,
  visibleGoals,
} from "./decisions.ts";

const uuid = () => crypto.randomUUID();
const project = (name: string) => ({
  id: uuid(),
  name,
  repositoryUrl: `https://github.com/example/${name}`,
  baseBranch: "main",
});
const first = project("Orumai");
const second = project("Pigment");
const goal: Goal = {
  id: uuid(),
  projectId: first.id,
  revision: uuid(),
  createdAt: 10,
  updatedAt: 10,
  title: "Resume work",
  brief: "",
  horizon: "next",
  requirements: [],
  taskIds: [],
};
const secondGoal: Goal = {
  ...goal,
  id: uuid(),
  projectId: second.id,
  title: "Export colors",
  horizon: "now",
};
const question: Decision = {
  id: uuid(),
  goalId: goal.id,
  projectId: first.id,
  revision: uuid(),
  createdAt: 1,
  updatedAt: 1,
  question: "Which files?",
  rationale: "Reduce clutter.",
  options: ["All", "Direct links"],
  recommended: 1,
  status: "open",
  deferredUntil: null,
  events: [],
  commit: null,
  sources: [],
};
const other: Decision = {
  ...question,
  id: uuid(),
  projectId: second.id,
  goalId: secondGoal.id,
  createdAt: 2,
  question: "Which format?",
  options: ["RGB", "HSL"],
};
const data: DecisionsSnapshot = {
  projects: [first, second],
  goals: [goal, secondGoal],
  tasks: [],
  decisions: [other, question],
  planning: [],
};
const step = (model: Model, ...messages: M[]) =>
  messages.reduce(
    (previous, message) => update(previous, message).model,
    model,
  );
const receive = (model: Model, snapshot = data) =>
  step(model, M.Received({ request: model.request!, data: snapshot }));
const open = (projectIds: string[] = []) =>
  receive(
    step(
      initial,
      M.Opened({
        accountId: "owner",
        route: { tab: "needs", projectIds, id: null },
      }),
    ),
  );

it("round trips a multi-project link and rejects malformed selections", () => {
  const route = {
    tab: "history" as const,
    projectIds: [first.id, second.id],
    id: question.id,
  };
  const url = new URL(decisionsHref(route), "https://orumai.test");
  expect(
    workspaceRouteFor(url.pathname, url.hash.slice(1), url.search)
      ?.decisionsRoute,
  ).toEqual(route);
  expect(workspaceRouteFor(url.pathname, "bad")).toBeNull();
  expect(workspaceRouteFor(url.pathname, "", "?tab=unknown")).toBeNull();
  expect(workspaceRouteFor(url.pathname, "", "?project=bad")).toBeNull();
});

it("holds the active question through refresh and scopes Plan without leaking the old selection", () => {
  const model = open();
  expect(model.choice).toBe(1);
  const selected = step(
    model,
    M.Selected({ id: other.id }),
    M.Chose({ choice: 0 }),
    M.Poll(),
  );
  expect(receive(selected)).toMatchObject({ selectedId: other.id, choice: 0 });
  expect(location(selected).id).toBe(other.id);
  expect(visibleGoals(model)).toEqual([secondGoal, goal]);
  const filtered = step(selected, M.ToggledProject({ id: first.id }));
  expect(selectedDecision(filtered)).toEqual(question);
  expect(visibleGoals(filtered)).toEqual([goal]);
  expect(step(filtered, M.AddGoal()).goalDraft?.projectId).toBe(first.id);
  const creating = step(filtered, M.AllProjects(), M.AddGoal());
  expect(location(creating)).toEqual({ tab: "plan", projectIds: [], id: null });
  expect(creating.goalDraft?.projectId).toBe("");
  expect(dirty(creating)).toBe(false);
  const draft = step(
    creating,
    M.ChangeGoal({ field: "title", value: "Try a new goal" }),
  );
  expect(discardsDraft(draft, M.Back())).toBe(true);
  expect(discardsDraft(draft, M.Poll())).toBe(false);
  expect(receive(step(draft, M.Poll())).goalDraft).toEqual(draft.goalDraft);
});

it("coalesces live changes during reads and keeps the current selection and draft", () => {
  const editing = step(
    open([first.id]),
    M.Selected({ id: question.id }),
    M.Chose({ choice: 0 }),
    M.AnswerChanged({ text: "Keep direct links" }),
  );
  const reading = update(editing, M.LiveChanged());
  expect(reading.commands).toHaveLength(1);
  const queued = update(reading.model, M.LiveChanged());
  expect(queued.commands).toBeUndefined();
  expect(step(queued.model, M.LiveChanged(), M.Poll())).toBe(queued.model);
  const fresh = receive(queued.model);
  expect(fresh.request).toBeTruthy();
  expect(fresh.request).not.toBe(reading.model.request);
  const replacement = { ...question, id: uuid(), createdAt: 0 };
  const synced = receive(fresh, {
    ...data,
    decisions: [...data.decisions, replacement],
  });
  expect(synced).toMatchObject({
    request: null,
    selectedId: question.id,
    detailOpen: true,
    choice: 0,
    answer: "Keep direct links",
    projectIds: [first.id],
  });
  expect(visibleDecisions(synced)).toEqual([replacement, question]);
});

it("retries a transient refresh failure on the next scheduled reconciliation", () => {
  const reading = step(open(), M.LiveChanged());
  const failed = step(
    reading,
    M.Failed({ request: reading.request!, status: 0 }),
  );
  expect(failed.error).toContain("refresh");
  const retry = update(failed, M.Poll());
  expect(retry.commands).toHaveLength(1);
  expect(receive(retry.model).error).toBeNull();
});

it("keeps a lost response retry idempotent and advances only after a confirmed answer", () => {
  const refreshing = step(open(), M.Poll());
  const saving = step(
    refreshing,
    M.Chose({ choice: null }),
    M.AnswerChanged({ text: "  Keep saved searches unchanged  " }),
    M.Answer(),
  );
  expect(saving.attempt).toMatchObject({
    action: "answer",
    choice: null,
    text: "Keep saved searches unchanged",
    revision: question.revision,
  });
  expect(receive(refreshing).data).toEqual(data);
  expect(
    step(
      saving,
      M.Answer(),
      M.Received({ request: refreshing.request!, data }),
    ),
  ).toBe(saving);
  const failed = step(
    saving,
    M.Failed({ request: saving.request!, status: 0 }),
  );
  const recovered = receive(step(failed, M.Poll()));
  expect(recovered.attempt).toEqual(saving.attempt);
  expect(recovered.error).toBe(failed.error);
  const retry = step(recovered, M.Answer());
  expect(retry.attempt).toEqual(saving.attempt);
  expect(
    step(failed, M.AnswerChanged({ text: "Change the default" }), M.Answer())
      .attempt?.requestId,
  ).not.toBe(saving.attempt?.requestId);
  const answered: Decision = {
    ...question,
    status: "answered",
    revision: uuid(),
    events: [
      {
        kind: "answer",
        text: "Keep saved searches unchanged",
        at: 3,
        choice: null,
      },
    ],
  };
  const result = receive(retry, { ...data, decisions: [answered, other] });
  expect(result.selectedId).toBe(other.id);
  expect(result.answer).toBe("");
  expect(result.notice).toContain("No task started");
  const history = step(
    result,
    M.Switched({ tab: "history" }),
    M.Queried({ query: "SAVED orumai resume" }),
  );
  expect(visibleDecisions(history)).toEqual([answered]);
});

it("refreshes on conflict and never silently applies a draft over a newer goal", () => {
  const editing = step(
    open(),
    M.OpenGoal({ id: goal.id }),
    M.EditGoal(),
    M.ChangeGoal({ field: "title", value: "My draft" }),
    M.SaveGoal(),
  );
  const refresh = step(
    editing,
    M.Failed({ request: editing.request!, status: 409 }),
  );
  const changed = { ...goal, revision: uuid(), title: "Updated elsewhere" };
  const result = receive(refresh, { ...data, goals: [changed] });
  expect(result.goalDraft?.title).toBe("My draft");
  expect(result.error).toContain("goal changed");
  expect(update(result, M.SaveGoal()).commands).toBeUndefined();
  expect(step(result, M.Cancel(), M.EditGoal()).goalDraft?.title).toBe(
    changed.title,
  );
});

it("restores due questions, keeps their history and clears the snapshot on access loss", () => {
  const deferred: Decision = {
    ...question,
    status: "deferred",
    deferredUntil: 20,
    events: [{ kind: "defer", text: "", choice: null, at: 10 }],
  };
  const model = {
    ...open(),
    data: { ...data, decisions: [deferred] },
    now: 19,
  };
  expect(visibleDecisions(model)).toEqual([]);
  expect(visibleDecisions({ ...model, now: 20 })).toEqual([deferred]);
  expect(visibleDecisions({ ...model, tab: "history" })).toEqual([deferred]);
  const polling = step(model, M.Poll());
  expect(
    step(polling, M.Failed({ request: polling.request!, status: 403 })).data,
  ).toBeNull();
  expect(
    update(polling, M.Failed({ request: polling.request!, status: 401 }))
      .outMessage,
  ).toBe("SessionExpired");
});

it("keeps unsent discussion with the original decision when another tab resolves it", () => {
  const note = "Would that change saved searches?";
  const polling = step(
    open(),
    M.ToggleDiscussion(),
    M.NoteChanged({ text: note }),
    M.Poll(),
  );
  const resolved: Decision = {
    ...question,
    revision: uuid(),
    status: "declined",
    events: [{ kind: "decline", text: "", choice: null, at: 10 }],
  };
  const result = receive(polling, { ...data, decisions: [resolved, other] });
  expect(result).toMatchObject({
    tab: "history",
    selectedId: question.id,
    note,
    detailOpen: true,
  });
  expect(discardsDraft(result, M.Reconsider())).toBe(true);
  expect(step(result, M.Cancel(), M.Switched({ tab: "needs" }))).toMatchObject({
    selectedId: other.id,
    note: "",
  });
});

it("keeps the edited goal usable when a linked task moves to another project", () => {
  const task = {
    id: uuid(),
    projectId: first.id,
    title: "Test search",
    status: "not-started",
  };
  const linked = { ...goal, taskIds: [task.id] };
  const editing = step(
    { ...open(), data: { ...data, goals: [linked], tasks: [task] } },
    M.OpenGoal({ id: linked.id }),
    M.EditGoal(),
    M.ChangeGoal({ field: "brief", value: "Keep this edit" }),
    M.Poll(),
  );
  const changed = receive(editing, {
    ...data,
    tasks: [{ ...task, projectId: second.id }],
  });
  expect(changed.goalDraft).toMatchObject({
    brief: "Keep this edit",
    taskIds: [],
  });
  expect(step(changed, M.SaveGoal()).attempt).toMatchObject({
    action: "updateGoal",
    taskIds: [],
  });
});

const direction: Decision = {
  ...question,
  status: "answered",
  events: [{ kind: "answer", choice: 1, text: "", at: 11 }],
};
const prerequisite = {
  id: uuid(),
  projectId: first.id,
  revision: uuid(),
  title: "Index documents",
  status: "not-started",
};
const offer: Decision = {
  ...question,
  id: uuid(),
  revision: uuid(),
  commit: "a".repeat(40),
  question: "Include direct links",
  implementation: {
    title: "Include direct links",
    scope: "Include files linked to a project.",
    exclusions: "Leave saved searches unchanged.",
    checks: ["Deduplicate files across projects."],
    goalRevision: goal.revision,
    repositoryUrl: first.repositoryUrl,
    baseBranch: first.baseBranch,
    releaseMode: "deploy",
    prerequisites: [prerequisite],
    directions: [{ id: direction.id, revision: direction.revision }],
  },
};
const proposed: DecisionsSnapshot = {
  ...data,
  tasks: [prerequisite],
  decisions: [direction, offer],
};
const automaticPlanning = [
  { projectId: first.id, enabled: true, revision: uuid() },
];
const pilot = () => ({ ...open(), data: { ...data, automaticPlanning } });
const activeJob = {
  requestId: uuid(),
  goalId: goal.id,
  decisionId: null,
  status: "active" as const,
  error: null,
};

it("surfaces a proactive question or task in the empty inbox without starting work", () => {
  const idle = receive(step(pilot(), M.Poll()), {
    ...data,
    decisions: [],
    automaticPlanning,
  });
  expect(needsCount(idle)).toBe(0);
  for (const incoming of [question, offer]) {
    const arrived = receive(step(idle, M.LiveChanged()), {
      ...proposed,
      automaticPlanning,
      decisions: incoming === question ? [question] : [direction, offer],
    });
    expect(needsCount(arrived)).toBe(1);
    expect(selectedDecision(arrived)).toBe(incoming);
    expect(arrived.attempt).toBeNull();
  }
});

it("offers an optional draft only for an eligible direction on an enabled project", () => {
  const m = pilot();
  expect(draftTaskAfterAnswer(m)).toBe(true);
  const optedOut = receive(
    step(m, M.SetDraftTask({ enabled: false }), M.LiveChanged()),
    m.data,
  );
  expect(canDraftTaskAfterAnswer(optedOut)).toBe(true);
  expect(draftTaskAfterAnswer(optedOut)).toBe(false);
  expect(step(optedOut, M.Answer()).attempt).not.toHaveProperty("draftTask");
  const another = step(optedOut, M.Selected({ id: other.id }));
  const full = {
    ...goal,
    taskIds: Array.from({ length: goalTaskLimit }, uuid),
  };
  for (const blocked of [
    open(),
    another,
    { ...m, data: { ...m.data, goals: [full] } },
    { ...m, data: { ...m.data, planning: [activeJob] } },
    {
      ...m,
      data: {
        ...m.data,
        automaticPlanning: [
          { projectId: first.id, enabled: false, revision: uuid() },
        ],
      },
    },
  ]) {
    expect(canDraftTaskAfterAnswer(blocked)).toBe(false);
    expect(
      step(blocked, M.SetDraftTask({ enabled: true }), M.Answer()).attempt,
    ).not.toHaveProperty("draftTask");
  }
  expect(
    draftTaskAfterAnswer(step(another, M.Selected({ id: question.id }))),
  ).toBe(true);
  expect(
    draftTaskAfterAnswer({
      ...m,
      data: { ...m.data, planning: [{ ...activeJob, implementation: true }] },
    }),
  ).toBe(true);
});

it("follows a live change racing an answer with a read and reports only the saved draft job", () => {
  const saving = step(pilot(), M.Answer());
  expect(saving.attempt).toMatchObject({ action: "answer", draftTask: true });
  const pending = update(saving, M.LiveChanged());
  expect(pending.commands).toBeUndefined();
  expect(pending.model.request).toBe(saving.request);
  const job = {
    ...activeJob,
    requestId: saving.attempt!.requestId,
    implementation: true,
  };
  const answered = { ...data, decisions: [direction], planning: [job] };
  expect(
    receive(saving, { ...answered, planning: [{ ...job, requestId: uuid() }] })
      .notice,
  ).toContain("No task started");
  const reading = update(
    pending.model,
    M.Received({ request: saving.request!, data: answered }),
  );
  expect(reading.model).toMatchObject({
    pending: false,
    attempt: null,
    loading: true,
  });
  expect(reading.model.notice).toContain("planning next steps");
  expect(reading.commands).toHaveLength(1);
  const ready = receive(reading.model, proposed);
  expect(ready).toMatchObject({
    selectedId: offer.id,
    request: null,
    notice: null,
  });
  expect(visibleDecisions(ready)).toEqual([offer]);
});

it("sorts a fresh offer before a stale one without pulling the owner away from a review", () => {
  const stale = {
    ...offer,
    id: uuid(),
    createdAt: 0,
    implementation: { ...offer.implementation!, goalRevision: uuid() },
  };
  const reviewing = step(
    { ...open(), data: { ...proposed, decisions: [direction, stale] } },
    M.OpenDecision({ id: stale.id }),
    M.LiveChanged(),
  );
  const result = receive(reviewing, {
    ...proposed,
    decisions: [direction, stale, offer],
  });
  expect(visibleDecisions(result)).toEqual([offer, stale]);
  expect(selectedDecision(result)).toBe(stale);
});
const approve = M.Approve({ id: offer.id, revision: offer.revision });
const review = (snapshot = proposed) =>
  step({ ...open(), data: snapshot }, M.OpenDecision({ id: offer.id }));

it("saves a goal status and reason with its revision and links, and explicitly resumes planning", () => {
  const linked = { ...goal, taskIds: [prerequisite.id] };
  const current = { ...proposed, goals: [linked] };
  const edit = step(
    { ...open(), data: current },
    M.OpenGoal({ id: linked.id }),
    M.EditGoal(),
  );
  expect(edit.goalDraft?.state).toBe("active");
  expect(step(edit, M.ChangeGoal({ field: "state", value: "invalid" }))).toBe(
    edit,
  );
  const changed = step(
    edit,
    M.ChangeGoal({ field: "state", value: "blocked" }),
    M.ChangeGoal({ field: "stateReason", value: "  Awaiting sign-off.  " }),
  );
  expect(dirty(changed)).toBe(true);
  expect(discardsDraft(changed, M.Back())).toBe(true);
  const refreshed = receive(step(changed, M.LiveChanged()), current);
  expect(refreshed.goalDraft).toEqual(changed.goalDraft);
  const save = step(refreshed, M.SaveGoal());
  expect(save.attempt).toMatchObject({
    action: "updateGoal",
    goalId: goal.id,
    revision: goal.revision,
    state: "blocked",
    stateReason: "Awaiting sign-off.",
    taskIds: [prerequisite.id],
  });
  const blocked = {
    ...linked,
    state: "blocked" as const,
    stateReason: "Awaiting sign-off.",
    revision: uuid(),
  };
  const after = receive(save, { ...current, goals: [blocked] });
  const editing = step(after, M.EditGoal());
  expect(editing.goalDraft?.stateReason).toBe(blocked.stateReason);
  expect(dirty(editing)).toBe(false);
  const resume = step(
    editing,
    M.ChangeGoal({ field: "state", value: "active" }),
    M.SaveGoal(),
  );
  expect(resume.attempt).toMatchObject({
    action: "updateGoal",
    revision: blocked.revision,
    state: "active",
    taskIds: blocked.taskIds,
  });
  expect(resume.attempt).not.toHaveProperty("stateReason");
  const conflict = step(
    resume,
    M.Failed({ request: resume.request!, status: 409 }),
  );
  const refreshedConflict = receive(conflict, { ...current, goals: [blocked] });
  expect(refreshedConflict.notice).toContain("pending automatic decisions");
  expect(refreshedConflict.goalDraft).toEqual(resume.goalDraft);
});

it("moves unanswered decisions to History on pause and back on reactivation without losing live edits", () => {
  const parked: DecisionsSnapshot = {
    ...proposed,
    goals: [{ ...goal, state: "blocked" }, secondGoal],
    decisions: [other, question, offer],
  };
  const writing = step(
    open(),
    M.AnswerChanged({ text: "Include external files too." }),
    M.LiveChanged(),
  );
  const moved = receive(writing, parked);
  expect(moved).toMatchObject({
    tab: "history",
    detailOpen: true,
    selectedId: question.id,
    answer: writing.answer,
  });
  expect(visibleDecisions(moved)).toEqual([question, offer]);
  expect(receive(step(moved, M.LiveChanged()), data)).toMatchObject({
    tab: "needs",
    selectedId: question.id,
    answer: writing.answer,
  });
  const inbox = step(moved, M.Cancel(), M.Switched({ tab: "needs" }));
  expect(visibleDecisions(inbox)).toEqual([other]);
  expect(needsCount(inbox)).toBe(1);
  const resumed = receive(step(inbox, M.LiveChanged()), {
    ...parked,
    goals: data.goals,
  });
  expect(needsCount(resumed)).toBe(3);
  expect(
    visibleDecisions(step(resumed, M.Switched({ tab: "history" }))),
  ).toEqual([]);
});

it("only lets owners dismiss pending work for an inactive goal and keeps the history accessible", () => {
  for (const state of [
    "blocked",
    "achieved",
    "superseded",
    "abandoned",
  ] as const) {
    const inactive = { ...goal, state };
    const blocked = review({
      ...proposed,
      goals: [inactive, secondGoal],
      automaticPlanning,
    });
    expect(blocked.tab).toBe("history");
    expect(selectedDecision(blocked)).toBe(offer);
    expect(visibleGoals(blocked)).toEqual([secondGoal, inactive]);
    expect(update(blocked, approve).commands).toBeUndefined();
    expect(step(blocked, M.Decline()).attempt).toMatchObject({
      action: "decline",
    });
    expect(step(blocked, M.Defer()).attempt).toMatchObject({ action: "defer" });
    const directionView = step(blocked, M.OpenDecision({ id: direction.id }));
    expect(directionView.tab).toBe("history");
    expect(step(directionView, M.Reconsider(), M.Plan())).toBe(directionView);
    const plan = step(blocked, M.OpenGoal({ id: goal.id }));
    expect(
      step(plan, M.Plan(), M.AddQuestion(), M.Retry({ jobId: uuid() })),
    ).toBe(plan);
    const withQuestion = step(
      receive(step(pilot(), M.Poll()), {
        ...data,
        automaticPlanning,
        goals: [inactive, secondGoal],
      }),
      M.OpenDecision({ id: question.id }),
    );
    expect(selectedDecision(withQuestion)).toBe(question);
    expect(canDraftTaskAfterAnswer(withQuestion)).toBe(false);
    expect(step(withQuestion, M.Answer(), M.Discuss())).toBe(withQuestion);
  }
});

it("pins the exact proposal, retries the same approval, and opens its task in History", () => {
  const reviewing = review();
  expect(reviewing.choice).toBeNull();
  expect(update(reviewing, M.Answer()).commands).toBeUndefined();
  expect(
    update(reviewing, M.Approve({ id: offer.id, revision: uuid() })).commands,
  ).toBeUndefined();
  expect(
    update(
      step(reviewing, M.NoteChanged({ text: "Keep the default?" })),
      approve,
    ).commands,
  ).toBeUndefined();
  const saving = step(reviewing, approve);
  expect(saving.attempt).toMatchObject({
    action: "approve",
    decisionId: offer.id,
    revision: offer.revision,
  });
  expect(step(saving, approve)).toBe(saving);
  const failed = step(
    saving,
    M.Failed({ request: saving.request!, status: 0 }),
  );
  expect(failed.error).toContain("Could not confirm approval");
  const retry = step(failed, approve);
  expect(retry.attempt).toEqual(saving.attempt);
  const approved: Decision = {
    ...offer,
    revision: uuid(),
    status: "answered",
    approvedTaskId: uuid(),
    events: [{ kind: "approve", choice: null, text: "", at: 12 }],
  };
  const snapshot = { ...proposed, decisions: [direction, approved] };
  const result = receive(retry, snapshot);
  expect(result).toMatchObject({
    selectedId: offer.id,
    tab: "history",
    detailOpen: true,
    attempt: null,
  });
  expect(
    visibleDecisions({ ...result, query: "approved deduplicate" }),
  ).toEqual([approved]);
  expect(step(result, approve, M.Reconsider())).toBe(result);
  const conflict = step(
    saving,
    M.Failed({ request: saving.request!, status: 409 }),
  );
  expect(receive(conflict, snapshot)).toMatchObject({
    selectedId: offer.id,
    tab: "history",
    attempt: null,
  });
});

it("blocks stale proposals even when the decision revision itself has not changed", () => {
  for (const changed of [
    { projects: [{ ...first, baseBranch: "other" }] },
    { projects: [{ ...first, repositoryUrl: second.repositoryUrl }] },
    { goals: [{ ...goal, revision: uuid() }] },
    {
      goals: [
        { ...goal, taskIds: Array.from({ length: goalTaskLimit }, uuid) },
      ],
    },
    { decisions: [offer] },
    { decisions: [offer, { ...direction, revision: uuid() }] },
    { decisions: [offer, direction, { ...direction, id: uuid() }] },
    { tasks: [{ ...prerequisite, revision: uuid() }] },
    { tasks: [{ ...prerequisite, projectId: second.id }] },
  ]) {
    const rejected = update(review({ ...proposed, ...changed }), approve);
    expect(rejected.commands).toBeUndefined();
    expect(rejected.model.error).toBeTruthy();
  }
});

it("surfaces a blocked task once under its existing approval and clears it on recovery", () => {
  const approved: Decision = {
    ...offer,
    createdAt: other.createdAt + 1,
    status: "answered",
    approvedTaskId: uuid(),
    events: [{ kind: "approve", text: "", at: 3, choice: null }],
  };
  const task = {
    id: approved.approvedTaskId!,
    projectId: first.id,
    title: approved.question,
    status: "not-started",
  };
  const claimFailure = {
    kind: "depth" as const,
    reference: uuid(),
    at: 100,
    attempts: 3,
  };
  const blocked = {
    ...data,
    decisions: [other, approved],
    tasks: [{ ...task, claimFailure }],
  };
  const showing = receive(
    step(
      initial,
      M.Opened({
        accountId: "owner",
        route: { tab: "needs", projectIds: [], id: approved.id },
      }),
    ),
    blocked,
  );
  expect(visibleDecisions(showing)).toEqual([approved, other]);
  const parked = receive(step(showing, M.LiveChanged()), {
    ...blocked,
    goals: [{ ...goal, state: "achieved" }, secondGoal],
  });
  expect(visibleDecisions(parked)).toEqual([approved, other]);
  expect(parked.tab).toBe("needs");
  expect(needsCount(showing)).toBe(2);
  expect(needsCount(step(showing, M.ToggledProject({ id: second.id })))).toBe(
    1,
  );
  const refreshed = receive(step(showing, M.Poll()), {
    ...blocked,
    tasks: [{ ...task, claimFailure: { ...claimFailure, attempts: 4 } }],
  });
  expect(refreshed).toMatchObject({
    tab: "needs",
    selectedId: approved.id,
    notice: null,
  });
  expect(needsCount(refreshed)).toBe(2);
  expect(
    step(
      refreshed,
      approve,
      M.Answer(),
      M.Reconsider(),
      M.Defer(),
      M.Decline(),
    ),
  ).toBe(refreshed);
  const history = step(
    refreshed,
    M.Switched({ tab: "history" }),
    M.Queried({ query: "blocked " + claimFailure.reference }),
  );
  expect(visibleDecisions(history)).toEqual([approved]);
  const recovered = receive(step(refreshed, M.Poll()), {
    ...blocked,
    tasks: [{ ...task, status: "in-progress" }],
  });
  expect(recovered).toMatchObject({
    tab: "needs",
    selectedId: other.id,
    notice: null,
  });
  expect(visibleDecisions(recovered)).toEqual([other]);
  expect(
    visibleDecisions(step(recovered, M.Switched({ tab: "history" }))),
  ).toEqual([approved]);
});
