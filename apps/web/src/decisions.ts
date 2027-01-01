import { Effect, Schema } from "effect";
import { UiSchema } from "effect/ui";
import * as Command from "./route-command.ts";
import type { ReturnWithOutMessage } from "./route-update.ts";
import {
  type Decision,
  DecisionCommand,
  DecisionsSnapshot,
  decisionsApi,
  type Goal,
  GoalState,
  goalTaskLimit,
  Horizon,
  implementationDescription,
  isActiveGoal,
} from "./decisions-contract.ts";
import { DecisionTab, DecisionsRoute } from "./decisions-route.ts";
import { itemsAccountHeader } from "./item-sync-contract.ts";
import { ItemId } from "./items-contract.ts";
import {
  approvalIssue,
  effectiveStatus,
  proposalLimit,
} from "./backlog-review.ts";

export { approvalIssue, effectiveStatus, proposalLimit };

const GoalDraft = Schema.Struct({
  id: Schema.NullOr(ItemId),
  revision: Schema.NullOr(ItemId),
  projectId: Schema.String,
  title: Schema.String,
  brief: Schema.String,
  horizon: Horizon,
  state: GoalState,
  stateReason: Schema.String,
  requirements: Schema.String,
  taskIds: Schema.Array(ItemId),
});
const QuestionDraft = Schema.Struct({
  question: Schema.String,
  rationale: Schema.String,
  options: Schema.String,
});
const editors = {
  goalDraft: Schema.NullOr(GoalDraft),
  proposalDraft: Schema.NullOr(QuestionDraft),
  choice: Schema.NullOr(Schema.Int),
  draftTask: Schema.NullOr(Schema.Boolean),
  answer: Schema.String,
  discussing: Schema.Boolean,
  note: Schema.String,
};
const clean = {
  goalDraft: null,
  proposalDraft: null,
  choice: null,
  draftTask: null,
  answer: "",
  discussing: false,
  note: "",
};

export const Model = Schema.Struct({
  accountId: Schema.String,
  data: Schema.NullOr(DecisionsSnapshot),
  tab: DecisionTab,
  projectIds: Schema.Array(ItemId),
  query: Schema.String,
  selectedId: Schema.NullOr(ItemId),
  detailOpen: Schema.Boolean,
  ...editors,
  loading: Schema.Boolean,
  pending: Schema.Boolean,
  request: Schema.NullOr(ItemId),
  refreshQueued: Schema.Boolean,
  attempt: Schema.NullOr(DecisionCommand),
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String),
  now: Schema.Int,
});
export type Model = typeof Model.Type;
export const initial: Model = {
  accountId: "",
  data: null,
  tab: "needs",
  projectIds: [],
  query: "",
  selectedId: null,
  detailOpen: false,
  ...clean,
  loading: false,
  pending: false,
  request: null,
  refreshQueued: false,
  attempt: null,
  error: null,
  notice: null,
  now: 0,
};

const id = { id: ItemId };
const text = { text: Schema.String };
export const Message = UiSchema.TaggedEnum({
  Opened: { accountId: Schema.String, route: DecisionsRoute },
  Refresh: {},
  Poll: {},
  LiveChanged: {},
  Received: { request: ItemId, data: DecisionsSnapshot },
  Failed: { request: ItemId, status: Schema.Int },
  Selected: id,
  Back: {},
  Switched: { tab: DecisionTab },
  ToggledProject: id,
  AllProjects: {},
  Queried: { query: Schema.String },
  Chose: { choice: Schema.NullOr(Schema.Int) },
  SetDraftTask: { enabled: Schema.Boolean },
  AnswerChanged: text,
  Answer: {},
  ToggleDiscussion: {},
  NoteChanged: text,
  Discuss: {},
  Defer: {},
  Decline: {},
  Reconsider: {},
  AddGoal: {},
  EditGoal: {},
  ChangeGoal: {
    field: Schema.Literals([
      "projectId",
      "title",
      "brief",
      "requirements",
      "horizon",
      "state",
      "stateReason",
    ]),
    value: Schema.String,
  },
  ToggleTask: id,
  SaveGoal: {},
  Cancel: {},
  Plan: {},
  SetAutomaticPlanning: { projectId: ItemId, enabled: Schema.Boolean },
  Implement: {},
  Approve: { id: ItemId, revision: ItemId },
  Retry: { jobId: ItemId },
  AddQuestion: {},
  ChangeQuestion: {
    field: Schema.Literals(["question", "rationale", "options"]),
    value: Schema.String,
  },
  SaveQuestion: {},
  OpenGoal: id,
  OpenDecision: id,
});
export type Message = typeof Message.Type;
type Result = ReturnWithOutMessage<Model, Message, "SessionExpired">;

const included = (model: Model, id: string) =>
  !model.projectIds.length || model.projectIds.includes(id);
const conflictNotice =
  "This item changed. Review the latest version before trying again.";
const outdatedGoal =
  "This goal changed. Copy your edits and cancel to review the latest version.";
const refreshError = "Could not refresh decisions. Try again.";
const order = { now: 0, next: 1, later: 2 };
export const visibleGoals = (model: Model) =>
  (model.data?.goals ?? [])
    .filter((g) => included(model, g.projectId))
    .sort(
      (a, b) =>
        Number(isActiveGoal(b)) - Number(isActiveGoal(a)) ||
        order[a.horizon] - order[b.horizon] ||
        b.updatedAt - a.updatedAt,
    );
export const approvedTask = (data: DecisionsSnapshot, decision: Decision) =>
  decision.approvedTaskId
    ? data.tasks.find(
        (task) =>
          task.id === decision.approvedTaskId &&
          task.projectId === decision.projectId,
      )
    : undefined;

const inactiveGoalIds = (data: DecisionsSnapshot) =>
  new Set(data.goals.filter((goal) => !isActiveGoal(goal)).map((g) => g.id));

// A blocked claim needs attention, but the approval stays answered. Reuse
// the History record so retries can never create new inbox rows.
const inbox = (model: Model) => {
  const { data } = model;
  if (!data) return [];
  const inactive = inactiveGoalIds(data);
  const blocked = new Map<string, string>();
  for (const task of data.tasks) {
    if (task.claimFailure) blocked.set(task.id, task.projectId);
  }
  return data.decisions.filter(
    (d) =>
      included(model, d.projectId) &&
      (d.approvedTaskId
        ? blocked.get(d.approvedTaskId) === d.projectId
        : !inactive.has(d.goalId) && effectiveStatus(d, model.now) === "open"),
  );
};
export const needsCount = (model: Model) => inbox(model).length;

export const visibleDecisions = (model: Model) => {
  const data = model.data;
  if (!data) return [];
  if (model.tab === "needs") {
    // Keep stale offers available for review, behind actionable replacements.
    const rows = inbox(model);
    const stale = new Set(
      rows.filter(
        (d) => d.implementation && !d.approvedTaskId && approvalIssue(data, d),
      ),
    );
    return rows.sort(
      (a, b) =>
        Number(!!b.approvedTaskId) - Number(!!a.approvedTaskId) ||
        Number(stale.has(a)) - Number(stale.has(b)) ||
        a.createdAt - b.createdAt,
    );
  }
  if (model.tab === "plan") return [];
  const inactive = inactiveGoalIds(data);
  const words = model.query.toLowerCase().trim().split(/\s+/u);
  return data.decisions
    .filter((d) => {
      if (!included(model, d.projectId)) return false;
      if (!d.events.length && !d.approvedTaskId && !inactive.has(d.goalId))
        return false;
      if (!model.query.trim()) return true;
      const failure = approvedTask(data, d)?.claimFailure;
      const haystack = [
        data.projects.find((p) => p.id === d.projectId)?.name,
        data.goals.find((g) => g.id === d.goalId)?.title,
        d.question,
        d.rationale,
        d.implementation && implementationDescription(d.implementation),
        d.approvedTaskId && "approved",
        failure && `blocked ${failure.kind} ${failure.reference}`,
        ...d.options,
        ...d.events.map((e) => e.text),
      ]
        .join(" ")
        .toLowerCase();
      return words.every((w) => haystack.includes(w));
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
};

export const selectedDecision = (m: Model) =>
  m.tab === "plan"
    ? undefined
    : m.data?.decisions.find((d) => d.id === m.selectedId);
export const selectedGoal = (m: Model) => {
  const goalId = m.tab === "plan" ? m.selectedId : selectedDecision(m)?.goalId;
  return m.data?.goals.find((g) => g.id === goalId);
};

export const canDraftTaskAfterAnswer = (model: Model) => {
  const { data } = model;
  const decision = selectedDecision(model);
  const goal = selectedGoal(model);
  return !!(
    data &&
    decision &&
    !decision.implementation &&
    !decision.productionReview &&
    !decision.approvedTaskId &&
    effectiveStatus(decision, model.now) === "open" &&
    goal &&
    isActiveGoal(goal) &&
    goal.projectId === decision.projectId &&
    !proposalLimit(goal) &&
    data.automaticPlanning?.some(
      (setting) => setting.projectId === decision.projectId && setting.enabled,
    ) &&
    !data.planning.some(
      (job) =>
        job.goalId === goal.id &&
        !job.decisionId &&
        !job.implementation &&
        job.status !== "failed",
    )
  );
};
export const draftTaskAfterAnswer = (model: Model) =>
  model.draftTask !== false && canDraftTaskAfterAnswer(model);

const selection = (m: Model, id: string | null, detailOpen: boolean): Model => {
  const rows = m.tab === "plan" ? visibleGoals(m) : visibleDecisions(m);
  const row = rows.find((r) => r.id === id) ?? rows[0];
  return {
    ...m,
    ...clean,
    selectedId: row?.id ?? null,
    choice:
      row && "recommended" in row && !row.implementation
        ? row.recommended
        : null,
    detailOpen: detailOpen && !!row && (!id || row.id === id),
    error: null,
    notice: null,
    attempt: null,
  };
};

const key = (account: string) => `orumai.decisionProjects.${account}`;
function rememberedProjects(account: string): readonly string[] {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(key(account)) ?? "[]",
    );
    if (Schema.is(Schema.Array(ItemId))(value)) return value;
  } catch {
    /* Blocked storage leaves the project picker usable in memory. */
  }
  return [];
}
const filterProjects = (m: Model, projectIds: readonly string[]) => {
  try {
    localStorage.setItem(key(m.accountId), JSON.stringify(projectIds));
  } catch {
    /* Tab only. */
  }
  return { model: selection({ ...m, projectIds }, null, false) };
};

const Load = Command.define("DecisionsRequest", {
  args: {
    request: ItemId,
    accountId: Schema.String,
    command: Schema.NullOr(DecisionCommand),
  },
  messages: [Message.Received, Message.Failed],
  execute: ({ request, accountId, command }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(decisionsApi, {
        method: command ? "POST" : "GET",
        ...(command ? { body: JSON.stringify(command) } : {}),
        headers: {
          [itemsAccountHeader]: accountId,
          ...(command
            ? { "content-type": "application/json", "x-effect-auth-csrf": "1" }
            : {}),
        },
        cache: "no-store",
        signal,
      });
      if (!response.ok)
        return Message.Failed({ request, status: response.status });
      const data = Schema.decodeUnknownSync(DecisionsSnapshot)(
        await response.json(),
      );
      return Message.Received({ request, data });
    }).pipe(
      Effect.timeout("20 seconds"),
      Effect.catch(() =>
        Effect.succeed(Message.Failed({ request, status: 0 })),
      ),
    ),
});

const error = (m: Model, message: string): Result => ({
  model: { ...m, error: message, notice: null },
});
const equivalent = Schema.toEquivalence(DecisionCommand);
function request(m: Model, input: DecisionCommand | null = null): Result {
  if (input && !Schema.is(DecisionCommand)(input))
    return error(m, "Check the required fields and their lengths.");
  // A lost reply can be retried safely with the same receipt key.
  const command =
    input &&
    m.attempt &&
    equivalent({ ...input, requestId: m.attempt.requestId }, m.attempt)
      ? m.attempt
      : input;
  const request = crypto.randomUUID();
  return {
    model: {
      ...m,
      request,
      refreshQueued: false,
      loading: !command,
      pending: !!command,
      attempt: command ?? m.attempt,
      ...(command ? { error: null, notice: null } : {}),
    },
    commands: [Load({ request, accountId: m.accountId, command })],
  };
}

function received(m: Model, data: DecisionsSnapshot): Model {
  const projectIds = m.projectIds.filter((id) =>
    data.projects.some((p) => p.id === id),
  );
  const next = {
    ...m,
    data,
    projectIds,
    now: Date.now(),
    request: null,
    refreshQueued: false,
    loading: false,
    pending: false,
  };
  const saved = m.pending ? m.attempt : null;
  if (!saved) {
    // If another tab resolves the question mid-edit, keep both drafts with
    // their original question. Never transfer them to the next inbox row.
    const decision = selectedDecision(next);
    const blocked = decision && approvedTask(data, decision)?.claimFailure;
    if (
      m.tab === "needs" &&
      decision?.approvedTaskId &&
      !selectedDecision(m)?.approvedTaskId &&
      !m.note.trim()
    ) {
      if (blocked) return selection(next, decision.id, m.detailOpen);
      return {
        ...selection({ ...next, tab: "history", query: "" }, decision.id, true),
        notice: "This proposal was already approved.",
      };
    }
    const goal = selectedGoal(next);
    const unsent = m.note.trim() || m.answer.trim();
    const parked = goal && !isActiveGoal(goal) && !decision?.approvedTaskId;
    const open = decision && effectiveStatus(decision, next.now) === "open";
    if (
      decision &&
      included(next, decision.projectId) &&
      (m.detailOpen || unsent) &&
      ((m.tab === "needs" && (parked || (!open && unsent))) ||
        (m.tab === "history" && open && !parked && !decision.events.length))
    ) {
      const tab = m.tab === "needs" ? "history" : "needs";
      if (!unsent)
        return selection({ ...next, tab, query: "" }, decision.id, true);
      return {
        ...next,
        tab,
        query: "",
        detailOpen: true,
        attempt: null,
        error: null,
        notice: conflictNotice,
      };
    }
    const rows =
      next.tab === "plan" ? visibleGoals(next) : visibleDecisions(next);
    const visible = rows.some((row) => row.id === next.selectedId);
    const creating = m.goalDraft && !m.goalDraft.id;
    if (m.data && (creating || visible || (!m.selectedId && !rows.length))) {
      const draft = m.goalDraft;
      const taskIds = draft?.taskIds.filter((id) =>
        data.tasks.some((t) => t.id === id && t.projectId === draft.projectId),
      );
      const tasksMoved =
        draft && taskIds && taskIds.length !== draft.taskIds.length;
      const staleGoal = draft?.id && draft.revision !== goal?.revision;
      const resumeConflict =
        m.notice === conflictNotice &&
        !staleGoal &&
        draft?.state === "active" &&
        goal &&
        !isActiveGoal(goal);
      const jobEnded = m.data.planning.some(
        (job) =>
          job.status !== "failed" &&
          !data.planning.some(
            (current) =>
              current.requestId === job.requestId &&
              current.status !== "failed",
          ),
      );
      return {
        ...next,
        goalDraft: tasksMoved ? { ...draft, taskIds } : draft,
        error: staleGoal
          ? outdatedGoal
          : m.error === refreshError
            ? null
            : m.error,
        notice: tasksMoved
          ? "Removed links to tasks that are no longer in this project."
          : resumeConflict
            ? "Couldn’t reactivate this goal. Resolve one of the project’s pending automatic decisions in Needs you or History and try again."
            : (jobEnded || blocked) && m.notice !== conflictNotice
              ? null
              : m.notice,
      };
    }
    const selected = selection(next, m.selectedId, m.detailOpen);
    return m.notice === conflictNotice
      ? { ...selected, notice: m.notice }
      : selected;
  }
  const updated = { ...next, attempt: null, notice: null, error: null };
  switch (saved.action) {
    case "setAutomaticPlanning":
      return {
        ...updated,
        notice: saved.enabled
          ? "Automatic planning enabled."
          : "Automatic planning paused.",
      };
    case "createGoal":
    case "updateGoal": {
      const id = saved.action === "createGoal" ? saved.requestId : saved.goalId;
      const project = data.goals.find((g) => g.id === id)?.projectId;
      const projectIds =
        project && !included(m, project) ? [project] : m.projectIds;
      return {
        ...selection({ ...updated, projectIds, tab: "plan" }, id, true),
        notice: "Goal saved.",
      };
    }
    case "propose":
      return {
        ...selection(
          { ...updated, tab: "needs", query: "" },
          saved.requestId,
          true,
        ),
        notice: "Question added.",
      };
    case "reconsider":
      return {
        ...selection(
          { ...updated, tab: "needs", query: "" },
          saved.decisionId,
          true,
        ),
        notice: "Decision reopened. Previous answers are kept in History.",
      };
    case "discuss":
      return {
        ...updated,
        note: "",
        notice: "Message saved. Waiting for Oru.",
      };
    case "approve":
      return {
        ...selection(
          { ...updated, tab: "history", query: "" },
          saved.decisionId,
          true,
        ),
        notice: "Task queued for Oru.",
      };
    case "implement":
      return { ...updated, notice: "Oru is looking for a useful next task." };
    case "retry":
    case "plan":
      return { ...updated, notice: "Request queued for Oru." };
    case "answer": {
      const job =
        saved.draftTask &&
        data.planning.find(
          (job) => job.requestId === saved.requestId && job.implementation,
        );
      return {
        ...selection(updated, null, m.detailOpen),
        notice: !job
          ? "Direction saved. No task started."
          : job.status === "failed"
            ? "Direction saved. Oru couldn’t draft a task. Retry from Plan."
            : "Direction saved. Oru is looking for a useful next task.",
      };
    }
    default:
      return {
        ...selection(updated, null, m.detailOpen),
        notice:
          saved.action === "defer"
            ? "Deferred until tomorrow."
            : "Decision declined.",
      };
  }
}

const lines = (value: string) =>
  value
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
const duplicates = (a: readonly string[]) => new Set(a).size !== a.length;
function saveGoal(m: Model): Result {
  const draft = m.goalDraft;
  if (!draft) return { model: m };
  const { id, revision, projectId, horizon, taskIds } = draft;
  if (id && selectedGoal(m)?.revision !== revision)
    return error(m, outdatedGoal);
  const requirements = lines(draft.requirements);
  if (!draft.title.trim() || !m.data?.projects.some((p) => p.id === projectId))
    return error(m, "Choose a project and describe the goal.");
  if (
    duplicates(requirements) ||
    requirements.length > 30 ||
    requirements.some((x) => x.length > 500)
  )
    return error(
      m,
      "Use up to 30 distinct requirements of at most 500 characters each.",
    );
  const fields = {
    requestId: crypto.randomUUID(),
    title: draft.title.trim(),
    brief: draft.brief.trim(),
    horizon,
    state: draft.state,
    ...(!isActiveGoal(draft) &&
      draft.stateReason.trim() && { stateReason: draft.stateReason.trim() }),
    taskIds,
    requirements,
  };
  return request(
    m,
    id && revision
      ? { ...fields, action: "updateGoal", goalId: id, revision }
      : { ...fields, action: "createGoal", projectId },
  );
}
function editGoal(m: Model, g?: Goal): Result {
  if (!m.data?.projects.length)
    return error(m, "Create a GitHub project in Tasks first.");
  const projects = m.data.projects.filter((p) => included(m, p.id));
  return {
    model: {
      ...m,
      ...clean,
      selectedId: g?.id ?? null,
      attempt: null,
      tab: "plan",
      query: "",
      detailOpen: true,
      error: null,
      notice: null,
      goalDraft: {
        id: g?.id ?? null,
        revision: g?.revision ?? null,
        projectId:
          g?.projectId ?? (projects.length === 1 ? projects[0]!.id : ""),
        title: g?.title ?? "",
        brief: g?.brief ?? "",
        horizon: g?.horizon ?? "now",
        state: g?.state ?? "active",
        stateReason: g?.stateReason ?? "",
        requirements: g?.requirements.join("\n") ?? "",
        taskIds: g?.taskIds ?? [],
      },
    },
  };
}

export const dirty = (m: Model) => {
  const draft = m.goalDraft;
  const goal = selectedGoal(m);
  if (draft)
    return (
      draft.title !== (goal?.title ?? "") ||
      draft.brief !== (goal?.brief ?? "") ||
      draft.requirements !== (goal?.requirements.join("\n") ?? "") ||
      draft.horizon !== (goal?.horizon ?? "now") ||
      draft.state !== (goal?.state ?? "active") ||
      draft.stateReason !== (goal?.stateReason ?? "") ||
      draft.taskIds.join() !== (goal?.taskIds.join() ?? "")
    );
  return !!(
    m.note.trim() ||
    m.answer.trim() ||
    (m.proposalDraft &&
      Object.values(m.proposalDraft).some((value) => value.trim()))
  );
};

export function discardsDraft(m: Model, message: Message) {
  if (m.pending) return false;
  switch (message._tag) {
    case "Back":
    case "Switched":
    case "Selected":
    case "OpenGoal":
    case "OpenDecision":
    case "AllProjects":
    case "ToggledProject":
    case "Queried":
    case "AddGoal":
    case "EditGoal":
    case "Decline":
    case "Defer":
    case "Reconsider":
      return dirty(m);
    default:
      return false;
  }
}
const jump = (
  m: Model,
  tab: Model["tab"],
  id: string | null = null,
): Result => ({
  model: selection({ ...m, tab, query: "" }, id, !!id),
});

export function update(m: Model, msg: Message): Result {
  switch (msg._tag) {
    case "Opened": {
      const { accountId, route } = msg;
      return request({
        ...initial,
        accountId,
        tab: route.tab,
        projectIds: route.projectIds.length
          ? route.projectIds
          : rememberedProjects(accountId),
        selectedId: route.id,
        detailOpen: !!route.id,
      });
    }
    case "LiveChanged":
      // A change can land after the snapshot was read but before its response
      // arrives. Queue one fresh read without superseding a save or its receipt.
      if (!m.accountId || m.refreshQueued) return { model: m };
      return m.request ? { model: { ...m, refreshQueued: true } } : request(m);
    case "Received": {
      if (msg.request !== m.request) return { model: m };
      const next = received(m, msg.data);
      return m.refreshQueued ? request(next) : { model: next };
    }
    case "Failed": {
      if (msg.request !== m.request) return { model: m };
      if (msg.status === 401)
        return { model: initial, outMessage: "SessionExpired" };
      const next = {
        ...m,
        loading: false,
        pending: false,
        request: null,
        refreshQueued: false,
      };
      if (msg.status === 403)
        return error(
          { ...initial, accountId: m.accountId },
          "Planning access is unavailable.",
        );
      if (msg.status === 409) {
        return request({ ...next, attempt: null, notice: conflictNotice });
      }
      if (!m.pending && m.refreshQueued) return request(next);
      if (!m.pending && m.error) return { model: next };
      const failed = error(
        next,
        !m.pending
          ? refreshError
          : m.attempt?.action === "approve"
            ? "Could not confirm approval. Refresh to check the result or retry this proposal."
            : "Could not save. Check your connection and try again.",
      );
      return m.refreshQueued ? request(failed.model) : failed;
    }
  }
  if (m.pending) return { model: m };
  const d = selectedDecision(m);
  const goal = selectedGoal(m);
  const draft = m.goalDraft;
  switch (msg._tag) {
    case "Poll":
      if (m.loading || (!m.data && m.error !== refreshError))
        return { model: m };
      return request(m);
    case "Refresh":
      return m.loading ? { model: m } : request({ ...m, error: null });
    case "Switched":
      return jump(m, msg.tab);
    case "Selected":
      return { model: selection(m, msg.id, true) };
    case "OpenGoal":
      return jump(m, "plan", msg.id);
    case "OpenDecision": {
      const row = m.data?.decisions.find((r) => r.id === msg.id);
      return row && m.data
        ? jump(m, inbox(m).includes(row) ? "needs" : "history", row.id)
        : { model: m };
    }
    case "Back":
      return { model: selection(m, m.selectedId, false) };
    case "AllProjects":
      return filterProjects(m, []);
    case "ToggledProject": {
      const ids = m.projectIds.includes(msg.id)
        ? m.projectIds.filter((x) => x !== msg.id)
        : [...m.projectIds, msg.id];
      return filterProjects(
        m,
        ids.length === m.data?.projects.length ? [] : ids,
      );
    }
    case "Queried":
      return { model: selection({ ...m, query: msg.query }, null, false) };
    case "Chose":
      return { model: { ...m, choice: msg.choice, error: null } };
    case "SetDraftTask":
      return canDraftTaskAfterAnswer(m)
        ? { model: { ...m, draftTask: msg.enabled } }
        : { model: m };
    case "AnswerChanged":
      return { model: { ...m, answer: msg.text, error: null } };
    case "NoteChanged":
      return { model: { ...m, note: msg.text, error: null } };
    case "ToggleDiscussion":
      return { model: { ...m, discussing: !m.discussing } };
    case "Approve": {
      if (
        !m.data ||
        !d?.implementation ||
        d.approvedTaskId ||
        d.id !== msg.id ||
        d.revision !== msg.revision ||
        effectiveStatus(d, m.now) !== "open" ||
        dirty(m)
      )
        return { model: m };
      const issue = approvalIssue(m.data, d);
      if (issue) return error(m, issue);
      return request(m, {
        requestId: crypto.randomUUID(),
        action: "approve",
        decisionId: d.id,
        revision: d.revision,
      });
    }
    case "Answer":
    case "Decline":
    case "Defer":
    case "Reconsider":
    case "Discuss": {
      if (!d || d.approvedTaskId || (d.implementation && msg._tag === "Answer"))
        return { model: m };
      if (
        msg._tag !== "Decline" &&
        msg._tag !== "Defer" &&
        (!goal || !isActiveGoal(goal))
      )
        return { model: m };
      const ref = {
        requestId: crypto.randomUUID(),
        decisionId: d.id,
        revision: d.revision,
      };
      if (msg._tag === "Discuss")
        return request(m, { ...ref, action: "discuss", text: m.note.trim() });
      if (msg._tag === "Answer") {
        if (m.choice === null && !m.answer.trim())
          return error(m, "Choose an answer or enter your own.");
        return request(m, {
          ...ref,
          action: "answer",
          choice: m.choice,
          text: m.answer.trim(),
          ...(draftTaskAfterAnswer(m) ? { draftTask: true } : {}),
        });
      }
      return request(m, {
        ...ref,
        action:
          msg._tag === "Decline"
            ? "decline"
            : msg._tag === "Defer"
              ? "defer"
              : "reconsider",
      });
    }
    case "AddGoal":
      return editGoal(m);
    case "EditGoal":
      return goal ? editGoal(m, goal) : { model: m };
    case "ChangeGoal": {
      const { field, value } = msg;
      if (
        !draft ||
        (field === "horizon" && !Schema.is(Horizon)(value)) ||
        (field === "state" && !Schema.is(GoalState)(value))
      )
        return { model: m };
      if (field === "projectId" && draft.id) return { model: m };
      return {
        model: {
          ...m,
          error: null,
          goalDraft: {
            ...draft,
            [field]: value,
            ...(field === "projectId" ? { taskIds: [] } : {}),
          },
        },
      };
    }
    case "ToggleTask": {
      if (!draft) return { model: m };
      const ids = draft.taskIds;
      const taskIds = ids.includes(msg.id)
        ? ids.filter((id) => id !== msg.id)
        : [...ids, msg.id];
      if (taskIds.length > goalTaskLimit)
        return error(m, `Link up to ${goalTaskLimit} tasks per goal.`);
      return { model: { ...m, error: null, goalDraft: { ...draft, taskIds } } };
    }
    case "SaveGoal":
      return saveGoal(m);
    case "Cancel":
      return { model: selection(m, m.selectedId, !!m.selectedId) };
    case "AddQuestion":
      if (!goal || !isActiveGoal(goal)) return { model: m };
      return {
        model: {
          ...m,
          proposalDraft: { question: "", rationale: "", options: "" },
          detailOpen: true,
          notice: null,
          error: null,
        },
      };
    case "ChangeQuestion":
      return m.proposalDraft
        ? {
            model: {
              ...m,
              error: null,
              proposalDraft: { ...m.proposalDraft, [msg.field]: msg.value },
            },
          }
        : { model: m };
    case "SaveQuestion": {
      if (!goal || !isActiveGoal(goal) || !m.proposalDraft) return { model: m };
      const { question, rationale } = m.proposalDraft;
      const options = lines(m.proposalDraft.options);
      if (
        options.length < 2 ||
        options.length > 5 ||
        options.some((x) => x.length > 400) ||
        duplicates(options)
      )
        return error(
          m,
          "Enter 2–5 distinct choices, one per line, up to 400 characters each.",
        );
      return request(m, {
        requestId: crypto.randomUUID(),
        action: "propose",
        goalId: goal.id,
        question: question.trim(),
        rationale: rationale.trim(),
        options,
        recommended: 0,
        sources: [],
      });
    }
    case "Plan":
    case "Implement":
      return goal &&
        isActiveGoal(goal) &&
        (msg._tag === "Plan" || !proposalLimit(goal)) &&
        !m.data?.planning.some(
          (job) => job.goalId === goal.id && !job.decisionId,
        )
        ? request(m, {
            requestId: crypto.randomUUID(),
            action: msg._tag === "Plan" ? "plan" : "implement",
            goalId: goal.id,
            revision: goal.revision,
          })
        : { model: m };
    case "SetAutomaticPlanning": {
      const settings = m.data?.automaticPlanning?.find(
        (s) => s.projectId === msg.projectId,
      );
      if (!settings) return { model: m };
      return request(m, {
        requestId: crypto.randomUUID(),
        action: "setAutomaticPlanning",
        projectId: msg.projectId,
        revision: settings.revision,
        enabled: msg.enabled,
      });
    }
    case "Retry":
      if (!goal || !isActiveGoal(goal)) return { model: m };
      return request(m, {
        requestId: crypto.randomUUID(),
        action: "retry",
        jobId: msg.jobId,
      });
  }
}

export const location = (m: Model): DecisionsRoute => ({
  tab: m.tab,
  projectIds: m.projectIds,
  id: m.detailOpen ? m.selectedId : null,
});
