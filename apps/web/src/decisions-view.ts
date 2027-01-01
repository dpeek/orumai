import {
  Checkbox,
  alert,
  backIcon,
  buttonClassName,
  buttonElement as button,
  circleCheckIconPaths,
  detailHeader,
  detailProperties,
  detailSection,
  empty,
  field,
  inputClassName,
  itemClassName,
  itemClassNames,
  itemGroup,
  messageCircleIconPaths,
  nativeSelect,
  outlineIcon,
  plusIcon,
  spinnerIcon,
  taskIconPaths,
  textareaClassName,
  timestamp,
  viewToggleGroup,
} from "@orumai/ui";
import { Effect } from "effect";
import { Component, Mount } from "effect/ui";
import type { Html } from "effect/ui/html";
import { reviewGoal } from "./backlog-review.ts";
import {
  deliveryHistory,
  reviewedRequirements,
} from "./decision-delivery-view.ts";
import {
  type Decision,
  type DecisionEvent,
  type DecisionsSnapshot,
  type Goal,
  type GoalState,
  type PlanningJob,
  type RequirementInspection,
  automaticPlanningPilot,
  goalTaskLimit,
  implementationDescription,
  isActiveGoal,
} from "./decisions-contract.ts";
import {
  Message,
  type Model,
  approvalIssue,
  approvedTask,
  canDraftTaskAfterAnswer,
  draftTaskAfterAnswer,
  effectiveStatus,
  needsCount,
  proposalLimit,
  selectedDecision,
  selectedGoal,
  visibleDecisions,
  visibleGoals,
} from "./decisions.ts";
import { runnerRepositoryName } from "./project-chat-contract.ts";
import { requirementChecks } from "./requirement-checks.ts";
import {
  hasCurrentSupport,
  requirementEvidence,
} from "./requirement-evidence.ts";
import { searchPath } from "./search-contract.ts";
import { runDisplay } from "./task-run-display.ts";
import { latestRunDetails } from "./task-run-view.ts";
import {
  taskProjectPath,
  tasksPath,
  taskTitleLimit,
} from "./tasks-contract.ts";
import {
  type ScreenSwitcherInputs,
  screenHeader,
  screenHeaderBack,
  workspace,
  workspaceListSkeleton,
  workspaceRetryButton,
} from "./workspace.ts";

type H = Html.H<Message>;
type Data = DecisionsSnapshot;
const horizons = { now: "Now", next: "Next", later: "Later" };
const goalStates = {
  active: "Active",
  blocked: "Blocked",
  achieved: "Achieved",
  abandoned: "Abandoned",
  superseded: "Superseded",
} satisfies Record<GoalState, string>;
const goalLabel = (goal: Goal) =>
  goal.state && goal.state !== "active"
    ? goalStates[goal.state]
    : horizons[goal.horizon];
const stoppedReasons = {
  satisfied: "Oru thinks the goal is met",
  blocked: "Oru found a blocker",
  "no-progress": "Oru found no useful next step",
};
const statusLabels = {
  open: "Needs you",
  answered: "Answered",
  deferred: "Deferred",
  declined: "Declined",
};
const evidenceLabels = {
  delivered: "Delivery linked",
  awaiting: "Awaiting delivery evidence",
  stale: "Needs fresh evidence",
};
const inspectionLabels = {
  supported: "Code and tests support this requirement",
  gap: "Gap found in code",
  uncertain: "Code review inconclusive",
};
const reviewActions = {
  stale: "View proposal",
  blocker: "View approval",
  evidence: "View in History",
};
const eventLabels: Record<DecisionEvent["kind"], string> = {
  answer: "Direction saved",
  approve: "Task approved",
  decline: "Declined",
  defer: "Deferred",
  reconsider: "Reopened",
  discuss: "You",
  reply: "Oru",
};

type Task = Data["tasks"][number];
const taskProgress = (task: Task, now: number) => {
  if (task.claimFailure) return "blocked before start";
  if (task.hold === "prerequisites") return "waiting for prerequisites";
  if (task.hold === "approval") return "approval needs review";
  return (
    (task.latestRun && runDisplay(task.latestRun, now)?.label) ||
    task.status.replaceAll("-", " ")
  );
};
const taskLink = (h: H, task: Task, now: number) =>
  h.span.children(
    h.a
      .attr("href", taskProjectPath(task.projectId, task.id))
      .children(task.title),
    h.span.class("decision-muted").children(" · ", taskProgress(task, now)),
  );
const claimFailureDetail = (
  failure: NonNullable<Task["claimFailure"]>,
  now: number,
  h: H,
) => {
  const { kind, reference, at, attempts } = failure;
  const reason = {
    depth:
      "The Worker needs a fix. Its task query exceeds D1’s expression depth limit.",
    temporary:
      "A temporary service error prevented Oru from starting this task.",
    unknown:
      "Oru could not start this task. Check the runner logs using the reference below.",
  }[kind];
  return alert(
    {
      severity: "warning",
      announcement: "status",
      message: reason + " Keep this approval. Oru will retry automatically.",
      action: h.div
        .class("decision-meta")
        .children(
          h.span.children(
            attempts === 1 ? "1 failed attempt" : `${attempts} failed attempts`,
            " · Last tried ",
            timestamp(at, now, h),
          ),
          h.span.children("Log reference ", h.code.children(reference)),
        ),
    },
    h,
  );
};

const decisionLabel = (data: Data, decision: Decision, now: number) => {
  if (decision.approvedTaskId) {
    const task = approvedTask(data, decision);
    return task ? "Approved · " + taskProgress(task, now) : "Approved";
  }
  const status = effectiveStatus(decision, now);
  if (status === "open") {
    const goal = data.goals.find((g) => g.id === decision.goalId);
    if (goal && !isActiveGoal(goal)) return "On hold · Goal " + goal.state;
  }
  if (decision.productionReview && status === "open")
    return "Production review";
  if (!decision.implementation) return statusLabels[status];
  if (status !== "open") return "Task proposal · " + statusLabels[status];
  if (approvalIssue(data, decision)) return "Task proposal · Needs revision";
  return decision.implementation.releaseMode === "deploy"
    ? "Task proposal · Deploy"
    : "Task proposal · Branch review";
};

export const FocusDecision = Mount.make(
  "FocusDecision",
  {},
  (node: HTMLElement) =>
    Effect.sync(() => {
      node.focus();
      return Component.noop;
    }),
);

const projectFilter = (model: Model, data: Data, h: H) => {
  const { projects } = data;
  const { projectIds, pending } = model;
  if (projects.length < 2 && !projectIds.length) return null;
  const choices = h.div
    .class("decision-actions")
    .attrs({ role: "group", "aria-label": "Filter by project" })
    .children(
      button(h, {
        variant: "quiet",
        size: "sm",
        props: { disabled: pending },
        onPress: Message.AllProjects(),
      })
        .attr("aria-pressed", projectIds.length ? "false" : "true")
        .children("All"),
      projects.map(({ id, name }) =>
        button(h, {
          variant: "quiet",
          size: "sm",
          props: { disabled: pending },
          onPress: Message.ToggledProject({ id }),
        })
          .key(id)
          .attr("aria-pressed", projectIds.includes(id) ? "true" : "false")
          .children(name),
      ),
    );
  return projects.length <= 3
    ? choices
    : h.details.children(
        h.summary.children(
          projectIds.length
            ? `Projects (${projectIds.length} selected)`
            : "All projects",
        ),
        choices,
      );
};

const row = (
  h: H,
  {
    id,
    title,
    context,
    select,
    current,
    disabled,
  }: {
    id: string;
    title: string;
    context: string;
    select: Message;
    current?: boolean;
    disabled: boolean;
  },
) =>
  h.li
    .key(id)
    .attr("data-slot", "item")
    .class(itemClassName())
    .children(
      h.button
        .attrs({
          type: "button",
          "data-slot": "item-link",
          "aria-current": current ? "page" : undefined,
        })
        .disabled(disabled)
        .class(itemClassNames.button)
        .on("click", select)
        .children(
          h.span
            .class(itemClassNames.content)
            .children(
              h.span.class(itemClassNames.description).children(context),
              h.span.class(itemClassNames.title).children(title),
            ),
        ),
    );

const emptyList = (model: Model, data: Data, h: H) => {
  const icon = outlineIcon(h, taskIconPaths);
  if (!data.projects.length)
    return empty(
      {
        title: "Connect a GitHub project",
        icon,
        description:
          "In your private workspace, add a project in Tasks or set the GitHub repository and base branch on an existing project.",
        action: h.a
          .attr("href", tasksPath)
          .class(buttonClassName({ variant: "outline", size: "sm" }))
          .children("Open Tasks"),
      },
      h,
    );
  if (model.tab === "history")
    return empty(
      {
        title: model.query.trim() ? "No matches" : "No past decisions",
        icon,
        description: model.query.trim()
          ? "Try another search."
          : "Answers, approvals, discussions and deferred decisions will appear here.",
      },
      h,
    );
  if (model.tab === "plan")
    return empty(
      {
        title: "No goals yet",
        icon,
        description: "Add a goal to describe the outcome you want.",
      },
      h,
    );
  const active = visibleGoals(model).filter(isActiveGoal);
  const goals = new Set(active.map((g) => g.id));
  const requests = data.planning.filter(
    (j) => !j.decisionId && goals.has(j.goalId),
  );
  const waiting = requests.some((j) => j.status !== "failed");
  return empty(
    {
      title: "Nothing needs you",
      icon: outlineIcon(h, circleCheckIconPaths),
      description: waiting
        ? "Oru has a planning request. New questions and proposals will appear here."
        : requests.length
          ? "A planning request failed. Open the goal in Plan to try again."
          : active.some((goal) => goal.planningNote)
            ? "Oru left a planning note in Plan. No task was queued."
            : goals.size
              ? "Oru’s task proposals and questions will appear here."
              : "Add or reactivate a goal in Plan.",
      action: button(h, {
        size: "sm",
        variant: "outline",
        props: { disabled: model.pending },
        onPress: Message.Switched({ tab: "plan" }),
      }).children("View plan"),
    },
    h,
  );
};

const list = (model: Model, data: Data, h: H) => {
  const { pending, tab } = model;
  const names = new Map(data.projects.map(({ id, name }) => [id, name]));
  const goals = new Map(data.goals.map(({ id, title }) => [id, title]));
  const planning = new Map(
    data.planning.filter((j) => !j.decisionId).map((j) => [j.goalId, j.status]),
  );
  const rows =
    tab === "plan"
      ? visibleGoals(model).map((goal) =>
          row(h, {
            id: goal.id,
            title: goal.title,
            context: [
              names.get(goal.projectId),
              goalLabel(goal),
              planning.get(goal.id) ?? (goal.planningNote && "Planning paused"),
            ]
              .filter(Boolean)
              .join(" · "),
            select: Message.Selected({ id: goal.id }),
            current: model.selectedId === goal.id,
            disabled: pending,
          }),
        )
      : visibleDecisions(model).map((d) =>
          row(h, {
            id: d.id,
            title: d.question,
            context: [
              names.get(d.projectId),
              tab === "history" || d.implementation || d.productionReview
                ? decisionLabel(data, d, model.now)
                : goals.get(d.goalId),
            ]
              .filter(Boolean)
              .join(" · "),
            select: Message.Selected({ id: d.id }),
            current: model.selectedId === d.id,
            disabled: pending,
          }),
        );
  return h.div.class("workspace-results").children(
    h.div.class("decision-filters").children(
      projectFilter(model, data, h),
      tab === "needs" &&
        data.automaticPlanning
          ?.filter(
            ({ projectId }) =>
              !model.projectIds.length || model.projectIds.includes(projectId),
          )
          .flatMap(({ projectId, enabled }) => [
            button(h, {
              variant: "outline",
              size: "sm",
              props: { disabled: pending },
              onPress: Message.SetAutomaticPlanning({
                projectId,
                enabled: !enabled,
              }),
            })
              .class("decision-automatic-planning")
              .attr(
                "aria-label",
                `${enabled ? "Pause" : "Enable"} automatic planning for ${names.get(projectId)}`,
              )
              .children(
                `${enabled ? "Pause" : "Enable"} automatic planning for ${names.get(projectId)}`,
              ),
            !enabled &&
              h.span
                .class("decision-muted")
                .children(
                  "When work runs out, Oru can use one read-only turn per UTC day to suggest a task, ask a question or leave a note in Plan. Tasks need your approval.",
                ),
          ]),
      tab === "history" &&
        data.projects.length > 0 &&
        h.input
          .class(inputClassName)
          .attrs({
            type: "search",
            "data-slot": "input",
            "aria-label": "Search history",
            placeholder: "Search history",
          })
          .value(model.query)
          .disabled(pending || !!model.note.trim() || !!model.answer.trim())
          .on("input", ({ value }) => Message.Queried({ query: value })),
    ),
    rows.length ? itemGroup(rows, h) : emptyList(model, data, h),
  );
};

const actions = (h: H, pending: boolean, caption: string, disabled: boolean) =>
  h.div.class("decision-actions").children(
    button(h, {
      size: "sm",
      props: {
        type: "submit",
        disabled: pending || disabled,
        focusableWhenDisabled: pending,
      },
    }).children(pending ? "Saving…" : caption),
    button(h, {
      size: "sm",
      variant: "ghost",
      props: { disabled: pending },
      onPress: Message.Cancel(),
    }).children("Cancel"),
  );

const multiline = (
  h: H,
  label: string,
  value: string,
  limit: number,
  disabled: boolean,
  change: (text: string) => Message,
  placeholder?: string,
  focus = false,
) =>
  field(
    label,
    (focus ? h.textarea.onMount(FocusDecision()) : h.textarea)
      .attrs({
        "data-slot": "textarea",
        maxlength: String(limit),
        rows: "3",
        placeholder,
      })
      .class(textareaClassName)
      .value(value)
      .disabled(disabled)
      .on("input", ({ value }) => change(value)),
    h,
  );

const goalForm = (
  draft: NonNullable<Model["goalDraft"]>,
  data: Data,
  pending: boolean,
  h: H,
) => {
  const tasks = data.tasks.filter((task) => task.projectId === draft.projectId);
  const change =
    (
      field:
        | "projectId"
        | "title"
        | "horizon"
        | "brief"
        | "requirements"
        | "state"
        | "stateReason",
    ) =>
    (value: string) =>
      Message.ChangeGoal({ field, value });
  return h.form
    .class("decision-content")
    .on("submit", () => (pending ? undefined : Message.SaveGoal()), {
      preventDefault: "always",
    })
    .children(
      h.h2.children(draft.id ? "Edit goal" : "Add goal"),
      h.div.class("decision-fields").children(
        nativeSelect(
          {
            label: "Project",
            value: draft.projectId,
            disabled: pending || !!draft.id,
            required: true,
            options: [
              { value: "", label: "Choose a project" },
              ...data.projects.map(({ id, name }) => ({
                value: id,
                label: name,
              })),
            ],
            onChange: change("projectId"),
          },
          h,
        ),
        nativeSelect(
          {
            label: "Horizon",
            value: draft.horizon,
            disabled: pending,
            options: Object.entries(horizons).map(([value, label]) => ({
              value,
              label,
            })),
            onChange: change("horizon"),
          },
          h,
        ),
        nativeSelect(
          {
            label: "Goal status",
            value: draft.state,
            disabled: pending,
            options: Object.entries(goalStates).map(([value, label]) => ({
              value,
              label,
            })),
            onChange: change("state"),
          },
          h,
        ),
      ),
      field(
        "What outcome do you want?",
        h.input
          .class(inputClassName)
          .attrs({
            "data-slot": "input",
            type: "text",
            maxlength: String(taskTitleLimit),
            required: "",
          })
          .value(draft.title)
          .disabled(pending)
          .onMount(FocusDecision())
          .on("input", ({ value }) => change("title")(value)),
        h,
      ),
      !isActiveGoal(draft) && [
        multiline(
          h,
          "Reason (optional)",
          draft.stateReason,
          1000,
          pending,
          change("stateReason"),
          draft.state === "blocked"
            ? "What would unblock this goal?"
            : "Why are you closing this goal?",
        ),
        h.p
          .class("decision-muted")
          .children(
            "Planning and new approvals pause until you set this goal to Active. Existing approvals stay in place.",
          ),
      ],
      multiline(
        h,
        "Brief (optional)",
        draft.brief,
        8000,
        pending,
        change("brief"),
        "Why does this matter? What’s out of scope?",
      ),
      multiline(
        h,
        "Requirements (one per line)",
        draft.requirements,
        30 * 500 + 29,
        pending,
        change("requirements"),
        "How will you know it works?",
      ),
      tasks.length > 0 &&
        h.details.children(
          h.summary.children(
            draft.taskIds.length
              ? `Linked tasks (${draft.taskIds.length})`
              : "Link existing tasks",
          ),
          tasks.map(({ id, title }) =>
            Checkbox(h, {
              key: id,
              props: {
                controlId: `decision-task-${id}`,
                label: title,
                checked: draft.taskIds.includes(id),
                disabled:
                  pending ||
                  (draft.taskIds.length >= goalTaskLimit &&
                    !draft.taskIds.includes(id)),
                trailing: true,
                accent: null,
              },
              onEmit: () => Message.ToggleTask({ id }),
            }),
          ),
        ),
      actions(h, pending, "Save goal", !draft.projectId || !draft.title.trim()),
    );
};

const questionForm = (
  draft: NonNullable<Model["proposalDraft"]>,
  goal: Goal,
  pending: boolean,
  h: H,
) => {
  const change =
    (field: "question" | "rationale" | "options") => (value: string) =>
      Message.ChangeQuestion({ field, value });
  return h.form
    .class("decision-content")
    .on("submit", () => (pending ? undefined : Message.SaveQuestion()), {
      preventDefault: "always",
    })
    .children(
      h.p.class("decision-meta").children(goal.title),
      h.h2.children("Add question"),
      !isActiveGoal(goal) &&
        h.p
          .class("decision-muted")
          .children(
            "This goal is no longer active. Copy your edits before canceling.",
          ),
      field(
        "Question",
        h.input
          .class(inputClassName)
          .attrs({
            "data-slot": "input",
            type: "text",
            maxlength: "300",
            required: "",
          })
          .value(draft.question)
          .disabled(pending)
          .onMount(FocusDecision())
          .on("input", ({ value }) => change("question")(value)),
        h,
      ),
      multiline(
        h,
        "Why ask now?",
        draft.rationale,
        2000,
        pending,
        change("rationale"),
      ),
      multiline(
        h,
        "Choices (one per line)",
        draft.options,
        5 * 400 + 4,
        pending,
        change("options"),
        "Enter 2–5 options with the recommendation first.",
      ),
      actions(
        h,
        pending,
        "Add question",
        !isActiveGoal(goal) ||
          !draft.question.trim() ||
          !draft.rationale.trim() ||
          !draft.options.trim(),
      ),
    );
};

const planning = (job: PlanningJob | undefined, pending: boolean, h: H) =>
  !job
    ? null
    : job.status === "failed"
      ? alert(
          {
            severity: "error",
            announcement: "status",
            message: job.error || "Oru couldn’t complete this request.",
            action: button(h, {
              variant: "outline",
              size: "sm",
              props: { disabled: pending },
              onPress: Message.Retry({ jobId: job.requestId }),
            }).children("Try again"),
          },
          h,
        )
      : h.div
          .class("decision-meta")
          .attr("role", "status")
          .children(
            spinnerIcon(h, 16),
            job.status === "queued"
              ? "Waiting for the runner…"
              : job.decisionId
                ? "Oru is writing a reply…"
                : "Oru is planning next steps…",
          );

const projectLink = (data: Data, id: string, h: H) =>
  h.a
    .attr("href", taskProjectPath(id))
    .children(data.projects.find((p) => p.id === id)?.name ?? "Project");

const planButton = (
  model: Model,
  data: Data,
  goal: Goal,
  job: PlanningJob | undefined,
  h: H,
) => {
  const pending = data.decisions.filter(
    (d) =>
      d.goalId === goal.id &&
      !d.approvedTaskId &&
      effectiveStatus(d, model.now) === "open",
  );
  // Oru's questions carry the inspected commit. A manually added question
  // or one from before the goal changed shouldn't hide the planning action.
  const open =
    pending.find((d) => d.implementation && !approvalIssue(data, d)) ??
    pending.find(
      (d) =>
        !d.implementation &&
        (d.productionReview || (d.commit && d.createdAt >= goal.updatedAt)),
    );
  return button(h, {
    size: "sm",
    props: {
      disabled:
        model.pending ||
        !!model.note.trim() ||
        (!open && (!!job || !!proposalLimit(goal))),
    },
    onPress: open ? Message.OpenDecision({ id: open.id }) : Message.Plan(),
  }).children(
    open
      ? open.implementation
        ? "Review task proposal"
        : "Review question"
      : "Plan next steps",
  );
};

const backlogReview = (model: Model, data: Data, goal: Goal, h: H) => {
  const findings = reviewGoal(data, goal, model.now);
  if (!findings.length) return null;
  const summary = ["Backlog review"];
  for (const [kind, label] of [
    ["blocker", "blocker"],
    ["stale", "stale proposal"],
  ] as const) {
    const count = findings.filter((finding) => finding.kind === kind).length;
    if (count) summary.push(`${count} ${label}${count === 1 ? "" : "s"}`);
  }
  for (const { kind, decisionId, title } of findings)
    if (kind === "evidence")
      summary.push(decisionId ? "Check delivery evidence" : title);
  return h.details.attr("aria-label", "Backlog review").children(
    h.summary.children(summary.join(" · ")),
    h.ol.class("decision-activity").children(
      findings.map(({ kind, title, detail, decisionId, taskId }) =>
        h.li.key(`${kind}:${decisionId}:${taskId}`).children(
          h.strong.children(title),
          h.p.class("decision-muted").children(detail),
          h.div.class("decision-meta").children(
            taskId &&
              h.a
                .class(buttonClassName({ variant: "quiet", size: "sm" }))
                .attr("href", taskProjectPath(goal.projectId, taskId))
                .attr("aria-label", `Open task · ${title}`)
                .children("Open task"),
            decisionId &&
              button(h, {
                size: "sm",
                variant: "quiet",
                props: { disabled: model.pending },
                onPress: Message.OpenDecision({ id: decisionId }),
              })
                .attr("aria-label", `${reviewActions[kind]} · ${title}`)
                .children(reviewActions[kind]),
          ),
        ),
      ),
    ),
  );
};

const inspectionDetails = (
  inspection: RequirementInspection,
  repository: string | undefined,
  now: number,
  h: H,
) => {
  const { status, current, commit, summary, at, code, test, check } =
    inspection;
  const sourceLabel =
    check && status === "supported"
      ? "Supported in code"
      : inspectionLabels[status];
  const checkLabel = check && `Worker test ${check.result}`;
  const citation = (label: string, { path, line }: typeof code) => {
    const title = `${label} · ${path}#L${line}`;
    if (!repository) return h.span.children(title);
    const file = path.split("/").map(encodeURIComponent).join("/");
    return h.a
      .attrs({
        href: `https://github.com/${repository}/blob/${commit}/${file}#L${line}`,
        target: "_blank",
        rel: "noreferrer",
      })
      .children(title);
  };
  return h.details
    .key(commit)
    .attr("aria-label", `Code review · ${inspection.text}`)
    .children(
      h.summary.children(
        current ? sourceLabel : "Earlier code review",
        checkLabel && ` · ${checkLabel}`,
        " · ",
        h.code.children(commit.slice(0, 8)),
      ),
      !current && h.strong.children(sourceLabel),
      h.p.children(summary),
      check &&
        h.p
          .attr("title", requirementChecks[check.id].title)
          .children(
            h.strong.children(checkLabel),
            " · ",
            requirementChecks[check.id].label,
          ),
      h.div
        .class("decision-meta")
        .children(citation("Code", code), test && citation("Test", test)),
      h.p
        .class("decision-muted")
        .children(
          "Oru reviewed the source ",
          timestamp(at, now, h),
          !check
            ? ". No test result or deployment is linked to this review."
            : check.result === "unavailable"
              ? ". The test result was unavailable. No deployment was checked."
              : ". The runner tested the Worker with an in-memory database. No deployment was checked.",
        ),
    );
};

const planningNote = (goal: Goal, h: H) => {
  const note = goal.planningNote;
  if (!note || !isActiveGoal(goal)) return null;
  return detailSection(
    {
      title: stoppedReasons[note.reason],
      content: [
        h.p.children(note.summary),
        h.p
          .class("decision-muted")
          .children(
            "Reviewed ",
            h.code.children(note.commit.slice(0, 8)),
            ". Automatic planning for this goal is paused. Edit the goal or choose Plan next steps to review it again.",
          ),
      ],
    },
    h,
  );
};

const goalDetail = (model: Model, data: Data, goal: Goal, h: H) => {
  const { pending } = model;
  const active = isActiveGoal(goal);
  const project = data.projects.find((p) => p.id === goal.projectId);
  const repository =
    project && automaticPlanningPilot(project)
      ? runnerRepositoryName(project.repositoryUrl)
      : undefined;
  const tasks = data.tasks.filter(
    (t) => t.projectId === goal.projectId && goal.taskIds.includes(t.id),
  );
  const decisions = data.decisions.filter((d) => d.goalId === goal.id);
  const evidence = requirementEvidence(goal, decisions);
  const limit = proposalLimit(goal);
  const job = data.planning.find((j) => j.goalId === goal.id && !j.decisionId);
  return h.article.class("decision-content").children(
    h.div
      .class("decision-meta")
      .children(projectLink(data, goal.projectId, h), " · ", goalLabel(goal)),
    detailHeader(
      {
        title: h.h2.children(goal.title),
        actions: [
          button(h, {
            size: "sm",
            variant: "ghost",
            props: { disabled: pending },
            onPress: Message.EditGoal(),
          }).children("Edit goal"),
        ],
      },
      h,
    ),
    !active && goal.stateReason && h.p.children(goal.stateReason),
    goal.brief && h.p.children(goal.brief),
    !active &&
      h.p
        .class("decision-muted")
        .children(
          "Planning is paused. To resume, edit the goal and set its status to Active.",
        ),
    !job && planningNote(goal, h),
    active &&
      h.div.class("decision-actions").children(
        planButton(model, data, goal, job, h),
        button(h, {
          variant: "outline",
          size: "sm",
          props: { disabled: pending },
          onPress: Message.AddQuestion(),
        }).children(plusIcon(h, "14"), "Add question"),
      ),
    active && limit && h.p.class("decision-muted").children(limit),
    active && planning(job, pending, h),
    active && backlogReview(model, data, goal, h),
    decisions.length > 0 &&
      detailSection(
        {
          title: "Decisions",
          count: decisions.length,
          content: itemGroup(
            decisions.map((d) =>
              row(h, {
                id: d.id,
                title: d.question,
                context: decisionLabel(data, d, model.now),
                select: Message.OpenDecision({ id: d.id }),
                disabled: pending,
              }),
            ),
            h,
          ),
        },
        h,
      ),
    evidence.length > 0 &&
      detailSection(
        {
          title: "Requirements",
          content: h.ol.children(
            evidence.map(({ text, status, inspection }) =>
              h.li
                .key(text)
                .children(
                  text,
                  status !== "unreviewed" &&
                    h.small
                      .class("decision-muted")
                      .children(
                        " · ",
                        status === "stale" && hasCurrentSupport(inspection)
                          ? "No delivery linked to this version"
                          : evidenceLabels[status],
                      ),
                  inspection &&
                    inspectionDetails(inspection, repository, model.now, h),
                ),
            ),
          ),
        },
        h,
      ),
    tasks.length > 0 &&
      detailSection(
        {
          title: "Linked tasks",
          count: tasks.length,
          content: h.ul.children(
            tasks.map((t) =>
              h.li.key(t.id).children(taskLink(h, t, model.now)),
            ),
          ),
        },
        h,
      ),
    project?.description &&
      h.details.children(
        h.summary.children("Project brief"),
        h.p.children(project.description),
      ),
  );
};

const events = (decision: Decision, now: number, h: H) =>
  decision.events.length > 0 &&
  detailSection(
    {
      title: "Activity",
      content: h.ol.class("decision-activity").children(
        decision.events.map((event, index) => {
          const choice =
            event.choice === null ? null : decision.options[event.choice];
          return h.li
            .key(String(index))
            .children(
              h.div
                .class("decision-meta")
                .children(
                  h.strong.children(eventLabels[event.kind]),
                  timestamp(event.at, now, h),
                ),
              choice && h.p.children(choice),
              event.text && event.text !== choice && h.p.children(event.text),
            );
        }),
      ),
    },
    h,
  );

const decisionActions = (model: Model, h: H, discuss = true) => {
  const { pending } = model;
  const writingNote = !!model.note.trim();
  const writingAnswer = !!model.answer.trim();
  const canDismiss = !pending && !writingNote && !writingAnswer;
  return [
    discuss &&
      button(h, {
        size: "sm",
        variant: "quiet",
        props: { disabled: pending || writingNote },
        onPress: Message.ToggleDiscussion(),
      })
        .attr("aria-expanded", model.discussing ? "true" : "false")
        .children(outlineIcon(h, messageCircleIconPaths), "Discuss"),
    button(h, {
      size: "sm",
      variant: "ghost",
      props: { disabled: !canDismiss },
      onPress: Message.Defer(),
    }).children("Defer until tomorrow"),
    button(h, {
      size: "sm",
      variant: "ghost",
      props: { disabled: !canDismiss },
      onPress: Message.Decline(),
    }).children("Decline"),
  ];
};

const choices = (model: Model, decision: Decision, h: H) => {
  const { pending, choice } = model;
  const writingNote = !!model.note.trim();
  const writingAnswer = !!model.answer.trim();
  const canAnswer =
    !pending && !writingNote && (choice !== null || writingAnswer);
  const radio = (text: string, index: number | null) =>
    h.label
      .class("decision-option")
      .key(String(index))
      .children(
        h.input
          .attrs({ type: "radio", name: "direction" })
          .disabled(pending)
          .checked(choice === index)
          .on("change", Message.Chose({ choice: index })),
        h.span.children(
          text,
          index === decision.recommended &&
            h.span.class("decision-recommendation").children(" · Recommended"),
        ),
      );
  return h.form
    .class("decision-choice-form")
    .on("submit", () => (canAnswer ? Message.Answer() : undefined), {
      preventDefault: "always",
    })
    .children(
      h.div
        .class("decision-choices")
        .attrs({ role: "radiogroup", "aria-label": "Direction" })
        .children(
          decision.options.map(radio),
          radio("Write my own answer", null),
        ),
      (choice === null || writingAnswer) &&
        multiline(
          h,
          choice === null
            ? "Your answer"
            : "Additional context for your answer",
          model.answer,
          4000,
          pending,
          (text) => Message.AnswerChanged({ text }),
        ),
      canDraftTaskAfterAnswer(model) &&
        Checkbox(h, {
          key: "draft-task",
          props: {
            controlId: "decision-draft-task",
            label: "Have Oru plan next steps",
            checked: draftTaskAfterAnswer(model),
            disabled: pending,
            trailing: false,
            accent: null,
          },
          onEmit: () =>
            Message.SetDraftTask({ enabled: !draftTaskAfterAnswer(model) }),
        }),
      h.div.class("decision-actions").children(
        button(h, {
          size: "sm",
          props: {
            type: "submit",
            disabled: !canAnswer,
            focusableWhenDisabled: pending,
          },
        }).children("Save direction"),
        decisionActions(model, h),
        writingAnswer &&
          button(h, {
            size: "sm",
            variant: "ghost",
            props: { disabled: pending },
            onPress: Message.AnswerChanged({ text: "" }),
          }).children("Clear answer text"),
      ),
      h.p
        .class("decision-muted")
        .children(
          writingNote
            ? "Send or discard your message before deciding."
            : draftTaskAfterAnswer(model)
              ? "Oru uses one read-only turn to suggest a task or ask a question. If there’s no useful next step, check Plan for a note. Tasks need your approval."
              : "Saving direction records your choice. No tasks start.",
        ),
    );
};

const implementationReview = (
  model: Model,
  data: Data,
  decision: Decision,
  goal: Goal,
  h: H,
) => {
  const offer = decision.implementation;
  if (!offer) return null;
  const task = approvedTask(data, decision);
  const description = h.div.class("decision-implementation").children(
    detailSection({ title: "Scope", content: h.p.children(offer.scope) }, h),
    offer.productionChange &&
      detailSection(
        {
          title: "Separate production approval required",
          content: h.p.children(offer.productionChange),
        },
        h,
      ),
    detailSection(
      { title: "Out of scope", content: h.p.children(offer.exclusions) },
      h,
    ),
    detailSection(
      {
        title: "Acceptance checks",
        content: h.ul.children(
          offer.checks.map((check) => h.li.children(check)),
        ),
      },
      h,
    ),
    offer.prerequisites.length > 0 &&
      detailSection(
        {
          title: "Prerequisites",
          content: h.ul.children(
            offer.prerequisites.map(({ id, title }) => {
              const current = data.tasks.find(
                (t) => t.id === id && t.projectId === decision.projectId,
              );
              return h.li
                .key(id)
                .children(
                  current
                    ? taskLink(h, { ...current, title }, model.now)
                    : title,
                );
            }),
          ),
        },
        h,
      ),
  );
  return h.div.class("decision-implementation").children(
    detailProperties(
      [
        { label: "Repository", value: offer.repositoryUrl },
        { label: "Base branch", value: h.code.children(offer.baseBranch) },
        {
          label: "Release",
          value:
            offer.releaseMode === "deploy"
              ? "Deploy after checks"
              : "Branch review",
        },
      ],
      h,
    ),
    decision.approvedTaskId
      ? [
          detailSection(
            {
              title: "Approved task",
              content: task
                ? h.div
                    .class("decision-approval")
                    .children(
                      taskLink(h, task, model.now),
                      task.claimFailure &&
                        claimFailureDetail(task.claimFailure, model.now, h),
                    )
                : h.p.children(
                    "This task is no longer available in the project.",
                  ),
            },
            h,
          ),
          task?.hold === "approval" &&
            h.p.children(
              "The task or its inputs have changed since approval. Oru cannot start it.",
              isActiveGoal(goal) && " Request a fresh proposal from the goal.",
            ),
          task?.latestRun &&
            !decision.deliveryAttempts?.some(
              (attempt) =>
                attempt.runId === task.latestRun?.id &&
                attempt.finishedAt !== null,
            ) &&
            latestRunDetails(task.latestRun, model.now, h),
          h.details.children(
            h.summary.children("Approved scope and checks"),
            description,
          ),
          reviewedRequirements(decision, goal, h),
          deliveryHistory(decision.deliveryAttempts, model.now, h),
        ]
      : [description, reviewedRequirements(decision, goal, h)],
  );
};

const approval = (
  model: Model,
  data: Data,
  decision: Decision,
  goal: Goal,
  goalJob: PlanningJob | undefined,
  h: H,
) => {
  const issue = approvalIssue(data, decision);
  const deploy = decision.implementation?.releaseMode === "deploy";
  return h.div.class("decision-choice-form").children(
    issue &&
      alert(
        {
          severity: "warning",
          announcement: "status",
          message:
            proposalLimit(goal) ??
            issue + " Review a fresh proposal before queuing work.",
        },
        h,
      ),
    (!issue || !!model.note.trim()) &&
      h.p
        .class("decision-muted")
        .children(
          model.note.trim()
            ? "Send or discard your message before deciding."
            : deploy && decision.implementation?.productionChange
              ? "Oru will deploy the preparation after checks. The staged change will return to Needs you for separate review."
              : deploy
                ? "Oru will implement one task, push to the base branch and deploy after checks pass."
                : "Oru will implement one task and publish a branch for review. You decide when to merge.",
        ),
    h.div.class("decision-actions").children(
      issue
        ? planButton(model, data, goal, goalJob, h)
        : button(h, {
            size: "sm",
            props: { disabled: model.pending || !!model.note.trim() },
            onPress: Message.Approve({
              id: decision.id,
              revision: decision.revision,
            }),
          }).children(
            deploy
              ? "Queue and deploy after checks"
              : "Queue for branch review",
          ),
      decisionActions(model, h),
    ),
    issue && planning(goalJob, model.pending, h),
  );
};

const decisionDetail = (
  model: Model,
  data: Data,
  decision: Decision,
  goal: Goal,
  h: H,
) => {
  const { pending } = model;
  const status = effectiveStatus(decision, model.now);
  const job = data.planning.find((j) => j.decisionId === decision.id);
  const goalJob = data.planning.find(
    (j) => j.goalId === goal.id && !j.decisionId,
  );
  const active = isActiveGoal(goal);
  const open = active && status === "open";
  const answered = active && status === "answered" && !decision.implementation;
  const limit = answered && proposalLimit(goal);
  return h.article.class("decision-content").children(
    h.div.class("decision-meta decision-context").children(
      projectLink(data, goal.projectId, h),
      button(h, {
        variant: "ghost",
        size: "sm",
        props: { disabled: pending },
        onPress: Message.OpenGoal({ id: goal.id }),
      }).children(goal.title),
      !active && h.span.children(goalLabel(goal)),
    ),
    h.h2.children(decision.implementation?.title ?? decision.question),
    h.p.children(decision.rationale),
    implementationReview(model, data, decision, goal, h),
    !open &&
      !!(model.note.trim() || model.answer.trim()) &&
      detailSection(
        {
          title: "Your unsent text",
          content: h.div.class("decision-choice-form").children(
            model.answer && h.p.children(model.answer),
            model.note && h.p.children(model.note),
            button(h, {
              size: "sm",
              variant: "outline",
              props: { disabled: pending },
              onPress: Message.Cancel(),
            }).children("Discard draft"),
          ),
        },
        h,
      ),
    !open &&
      !decision.implementation &&
      h.details.children(
        h.summary.children("Original choices"),
        h.ol.children(
          decision.options.map((option, index) =>
            h.li.children(
              option,
              index === decision.recommended && " · Recommended",
            ),
          ),
        ),
      ),
    (decision.implementation ||
      decision.sources.length > 0 ||
      !!decision.commit) &&
      h.details.children(
        h.summary.children(
          decision.implementation ? "Exact task text and sources" : "Sources",
        ),
        decision.implementation &&
          h.p
            .class("decision-task-text")
            .children(implementationDescription(decision.implementation)),
        decision.commit &&
          h.p.children("Reviewed commit ", h.code.children(decision.commit)),
        decision.sources.length > 0 &&
          h.ul.children(
            decision.sources.map((source) => h.li.children(source)),
          ),
      ),
    !decision.approvedTaskId &&
      (open
        ? decision.implementation
          ? approval(model, data, decision, goal, goalJob, h)
          : choices(model, decision, h)
        : h.div.class("decision-actions").children(
            status !== "open" && h.strong.children(statusLabels[status]),
            status === "open" && [
              h.p
                .class("decision-muted")
                .children(
                  "Reactivate the goal in Plan to resume this decision.",
                ),
              ...decisionActions(model, h, false),
            ],
            status === "deferred" &&
              decision.deferredUntil !== null &&
              timestamp(decision.deferredUntil, model.now, h),
            answered && planButton(model, data, goal, goalJob, h),
            active &&
              button(h, {
                size: "sm",
                variant: "outline",
                props: { disabled: pending },
                onPress: Message.Reconsider(),
              }).children(
                status === "deferred" ? "Return to inbox" : "Reconsider",
              ),
          )),
    limit && h.p.class("decision-muted").children(limit),
    answered && planning(goalJob, pending, h),
    answered && !goalJob && planningNote(goal, h),
    events(decision, model.now, h),
    open && planning(job, pending, h),
    open &&
      model.discussing &&
      h.form
        .class("decision-choice-form")
        .on(
          "submit",
          () =>
            pending || job || !model.note.trim()
              ? undefined
              : Message.Discuss(),
          {
            preventDefault: "always",
          },
        )
        .children(
          multiline(
            h,
            "Discuss with Oru",
            model.note,
            4000,
            pending,
            (text) => Message.NoteChanged({ text }),
            "Ask about a trade-off or suggest a change…",
            true,
          ),
          h.div.class("decision-actions").children(
            button(h, {
              size: "sm",
              variant: "outline",
              props: {
                type: "submit",
                disabled: pending || !!job || !model.note.trim(),
              },
            }).children("Send to Oru"),
            !!model.note.trim() &&
              button(h, {
                size: "sm",
                variant: "ghost",
                props: { disabled: pending },
                onPress: Message.NoteChanged({ text: "" }),
              }).children("Discard message"),
          ),
        ),
  );
};

const detail = (model: Model, data: Data, h: H) => {
  const goal = selectedGoal(model);
  const decision = selectedDecision(model);
  if (model.goalDraft) return goalForm(model.goalDraft, data, model.pending, h);
  if (!goal) return null;
  if (model.proposalDraft)
    return questionForm(model.proposalDraft, goal, model.pending, h);
  if (model.tab === "plan") return goalDetail(model, data, goal, h);
  return decision ? decisionDetail(model, data, decision, goal, h) : null;
};

export const view = (
  model: Model,
  { screenSwitcher }: ScreenSwitcherInputs,
  h: H,
) => {
  const { pending, data } = model;
  const form = !!(model.goalDraft || model.proposalDraft);
  const content = data && detail(model, data, h);
  const pane = h.div
    .key(form ? "draft" : (model.selectedId ?? "decision-detail"))
    .class("workspace-detail")
    .attrs({
      role: "region",
      "aria-label": model.tab === "plan" ? "Plan details" : "Decision details",
      tabindex: "-1",
    });
  return workspace(
    {
      className: "decisions-workspace",
      layout: "split",
      hasSelection: !!content && model.detailOpen,
      header: screenHeader(
        {
          title: "Decisions",
          screenSwitcher,
          navigation: [
            screenSwitcher("sidebar"),
            h.span
              .class("decision-search")
              .children(
                screenHeaderBack(
                  { href: searchPath, label: "Back to Search" },
                  h,
                ),
              ),
            h.span.class("decision-back").children(
              button(h, {
                size: "icon-sm",
                variant: "ghost",
                props: { disabled: pending },
                onPress: Message.Back(),
              })
                .attr("aria-label", "Back to list")
                .children(backIcon(h)),
            ),
          ],
          viewControls: [
            viewToggleGroup(
              {
                label: "Decisions view",
                value: model.tab,
                disabled: pending,
                items: [
                  {
                    value: "needs",
                    label: data
                      ? `Needs you (${needsCount(model)})`
                      : "Needs you",
                  },
                  { value: "plan", label: "Plan" },
                  { value: "history", label: "History" },
                ],
                onToggle: (tab) => Message.Switched({ tab }),
              },
              h,
            ),
          ],
          endControls: [
            button(h, {
              variant: "ghost",
              size: "icon-sm",
              props: { disabled: model.loading || pending },
              onPress: Message.Refresh(),
            })
              .attrs({
                "aria-label": "Refresh decisions",
                title: "Refresh decisions",
              })
              .children(
                model.loading
                  ? spinnerIcon(h, 16)
                  : outlineIcon(h, ["M20 11a8 8 0 1 0-2 6M20 5v6h-6"]),
              ),
          ],
          primaryAction:
            data &&
            data.projects.length > 0 &&
            !form &&
            button(h, {
              variant: "outline",
              size: "sm",
              props: { disabled: pending },
              onPress: Message.AddGoal(),
            })
              .attr("aria-label", "Add goal")
              .children(
                plusIcon(h, "14"),
                h.span.class("decision-add-label").children("Add goal"),
              ),
          feedback: [
            alert(
              {
                severity: "error",
                message: model.error,
                announcement: "alert",
                action:
                  !data && !model.loading
                    ? workspaceRetryButton(Message.Refresh(), h)
                    : undefined,
              },
              h,
            ),
            h.p
              .class("workspace-header-progress")
              .attr("role", "status")
              .children(model.notice),
          ],
        },
        h,
      ),
      list: h.div
        .class("workspace-list")
        .children(
          data
            ? list(model, data, h)
            : model.loading && workspaceListSkeleton(h),
        ),
      detail:
        content &&
        (model.detailOpen && !form
          ? pane.onMount(FocusDecision())
          : pane
        ).children(content),
    },
    h,
  );
};
