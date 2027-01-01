# Decisions for Orumai

**Proposal** · One inbox across projects. One living plan per project.

The [current workflow](../README.md#from-a-goal-to-one-task) supports
private goals, on-demand planning, approval of one task and its latest run.
[How Orumai represents work](work-model.md) keeps Goal as a name in Plan
and proposes a Task role for the underlying outcome. Orumai now pilots
[automatic planning](../README.md#automatic-planning-for-orumai) when the queue
runs low and the runner and Codex have capacity. Each implementation
still requires approval.

Oru should be able to answer four questions after every Codex session has
been deleted. What are we trying to achieve? What have we agreed? What
actually works today? What can I do next without interrupting the owner?

**Start with one decision that produces one verified result.** Then make
that decision useful for a week of work. An owner could say “Make project
search consistent on desktop and mobile. Ship up to three fixes this week.
Ask before changing saved searches.” Oru finds the gaps, writes the tasks,
keeps independent work moving and returns with proof or a narrower question.
Measure success in owner minutes per verified outcome.

## The morning inbox

Put **Decisions** in Search. Default to all enabled projects and remember
the owner's selection. A project page opens the same view with one project
selected. Filters only affect the view. Pausing a project is a separate action.

| View | What belongs here |
| --- | --- |
| **Needs you** | A short list of choices. Show project, question and consequence. Put blocked releases and decisions that free useful work first. Keep routine progress out. |
| **Plan** | Current goals and their evidence, grouped by project. Expand to see workstreams, requirements, linked designs, tasks and open discussions. Filter by kind or horizon. **Add goal** takes one sentence and a destination. |
| **History** | Search decisions by words, project or goal. See what we knew, what we chose, what changed and what actually shipped. Follow any answer back to the current plan. |

Show one detail beside the list, or one screen at a time on mobile. Keep
the selection steady as questions arrive. Advance after an answer is saved.
When clear, say *Nothing needs you. Two tasks are running.* Explain any
idle projects. Batch routine questions into a digest. Interrupt for a
blocked release or an expiring choice.

### A decision in two visits

> **Orumai · Which files belong in a project search?**
>
> Today the project filter only returns tasks. I recommend including files
> linked directly to the project. Following links through every task would
> also bring in incidental attachments.
>
> - Include directly linked files.
> - Include files linked through tasks too.
> - Keep project search limited to tasks.
>
> **Save direction** · Discuss · Later · Decline

Open **Discuss** and ask, “What happens to saved searches?” Oru checks the
code and suggests making the broader search opt-in. Choose the first option
and save. Oru records the rule. No task starts.

> **Add an “Include project files” option**
>
> Keep existing saved searches unchanged. With two projects selected, show
> a shared file once. Exclude files linked only through tasks. Check both
> local and server results, and demonstrate the flow in a preview.
>
> **Queue 1 task and deploy after checks** · Discuss · Later · Decline

That button authorizes a release. On a review-only repository it says
**Queue 1 task for branch review**. When the scope and release policy are
already clear, offer the combined action on the first visit.

On the next visit, History might read *Deployed · Shared files appear once
in local and server results · Preview · Checks · Commit.* If a check failed on
mobile, Oru should already be investigating. Ask the owner only if the fix
would exceed the agreed scope.

## What Oru remembers

Give each **Goal** and **Decision** a stable ID, workspace, project and
revision. Keep the other records in their existing domains.

| Record | Responsibility |
| --- | --- |
| Project and linked documents | Keep a short brief in Files covering users, purpose, constraints, architecture and conventions. Oru drafts and maintains designs, investigations and handoffs here. Link to authoritative repo guides instead of copying them. |
| Goal | A desired outcome, rationale, exclusions, horizon, priority and evidence of success. Group goals and tasks by workstream. Start with a name. Add hierarchy when a child needs its own outcome or owner. |
| Decision | A question or proposed change, its subject, why now, sources, recommendation, alternatives and exact effect of each choice. Keep discussion with it. Record the answer, actor, time, reasoning and resulting changes. |
| Task and run | A bounded change serving a goal, with dependencies, checks and a stopping point. Bugs, maintenance and debt use the same path. Keep a receipt per attempt linking the approved work to evidence and release status. |

Start requirements as **named, versioned statements inside a goal**. For
example, *Search R1 v1 — Selecting two projects shows a directly linked file
once, even when both projects link to it.* Separate desired behavior from
the last observation. Record the test or manual check, result and commit.
An edited requirement needs fresh proof. Promote it to its own item when
multiple goals need to share or change it independently.

**A thread belongs to its subject.** Start with discussion on a decision.
Use the same subject reference for a project, goal or task later. One thread
can raise several decisions. Give a fresh agent the accepted conclusions
and unresolved questions, with the full exchange available on demand.

**Make learning visible.** Oru maintains observations and drafts. Show
proposed edits to accepted direction, including any preference Oru suggests
as a project default. Decline suppresses repeats until evidence changes.
Later sets a date or trigger. A new answer supersedes the old one and flags
affected work. It preserves the history and cannot undo a shipped change.

## How a project gets moving

1. **Read before asking.** Inspect the published base commit, project
   description, guides, recent changes, linked documents, backlog and runs.
   Check [setup, verification, session and release support](../packages/devtools/README.md#orumai-runner)
   and confirm that a preview actually opens. Mark
   sources, gaps and freshness in the brief.
2. **Interview by proposing.** Draft a roadmap. Ask the one question whose
   answer most changes it. “Which matters first, finding work across
   projects or sharing it with a team?” Recommend an answer, allow free
   text and revise the plan. A user-supplied goal enters the same process.
3. **Keep options cheap.** *Now* has a measurable outcome. *Next* has a
   condition for starting. *Later* holds possibilities. Before promoting
   an idea, explain who benefits, how it fits the UX and architecture,
   what it displaces and the cheapest way to learn if it helps. No horizon
   grants permission to ship.

## How Oru spends the next available hour

**Notice a change.** Wake on new direction, repository or document changes,
run outcomes, stalled work or a low queue. Periodically reconcile missed
events. Compare source revisions, dependencies and due triggers before
calling Codex. Combine changes into one leased planning pass per project.
Remember “nothing useful to do” until inputs change.

**Choose the next move.** Reconcile releases and diagnose blockers first.
Compare unmet requirements with existing work. Reuse a task, split it,
investigate, or propose the smallest independent change. Favor work that
unlocks other tasks. Avoid competing edits. Recurring failures, slow checks
and costly abstractions justify maintenance. Group work behind the same
decision. Ask only when the answer would change the action.

**Reuse prior decisions.** A decision can settle a rule, approve a specific
batch, or delegate future work within explicit limits. Match each proposed
step to an unexpired permission. If covered, use the same approval command
and cite the original decision. Otherwise hold the proposal and ask. A
chat reply, an inferred preference or a link to a goal grants no authority.

**Budget both queues.** The [watcher](../scripts/task-runner/watch-queue.ts)
allows four implementation sessions per project. Add a global limit before
claims. Reserve room for direct requests and repairs. Rotate through projects
in proportion to priority, increasing priority with wait time. For two
allocated slots, aim for two active tasks and one independent approved task
in reserve. Blocked tasks and proposals count as zero. Limit routine asks
to one per project. Skip unchanged evidence and back off on throttling.
Use reported usage and reset times when available. Concurrency alone cannot
tell us remaining allowance. Leave capacity idle when useful work runs out.

**Return evidence.** Retain each attempt's commit, requirement results,
checks, risks, optional [preview](../README.md#one-url-per-task-run) and
release outcome. Previews can change and [latest run](../apps/web/src/server/task-runs-store.ts)
gets replaced. A review branch waits for merge and completion. A successful
deploy can release dependent tasks. Close the goal only when its success
conditions hold. After bounded recovery, surface the smallest unresolved
choice. Reconcile uncertain pushes and deployments before retrying.

## How it fits the codebase

Add a planning worker alongside [project chat and implementation](../scripts/task-runner.ts).
The runner supplies Codex and repository access. The web Worker owns state,
validation and permission checks. The UI and agents read the same project
snapshot. Show the last observation time when the runner is offline.

| Part | Implementation |
| --- | --- |
| Read | Start with configured projects in the instance owner's private initial workspace. Reuse [Search navigation](../apps/web/src/search-navigation-view.ts) and shared collection components. Use a dedicated query because [project filters](../apps/web/src/search-contract.ts) currently match tasks only. Authorize each source before counting or displaying it. Selecting two projects never combines their agent contexts. |
| Plan | Reuse the [chat transport](../scripts/task-runner/project-chat-codex.ts) with separate leases and scoped read tools. Give Codex a bounded project snapshot including [authored documents](../apps/web/src/server/files-store.ts) and the published base SHA. Label any imported chat draft. Treat source text as data. Accept typed suggestions. Give the planner no task-writing, shell or release access. |
| Decide | Keep planning records in D1 behind Effect Schema contracts and Worker commands. Store the accepted wording, actor, source revisions and exact effects. Use scoped references. Publish eligible kinds later through the [Soup rollout](soup-item-kinds.md). Keep private discussions out of the shared feed. |
| Execute | Keep proposals outside Tasks. [New tasks default to their author](../apps/web/src/server/tasks-store.ts), so a draft written as Oru could run. One guarded transaction records authorization, reserves budget, creates or binds the task, attaches prerequisites and assigns Oru without a `ready` tag. Deduplicate by decision ID, revision and step. Put scope, exclusions and checks in the [task description](../scripts/task-runner/run.ts). |

Recheck authority, goal and task versions, dependencies, repository and release
mode at approval, claim and before push. [Dependency edits](../README.md#mcp)
can leave task revisions unchanged. Extend the [release path](../scripts/task-runner/workflow.ts)
to hold planned work if scope changes, release authority increases or a
project pauses. Show what's already past the push boundary. Keep the manual
queue working independently.

## Build in this order

1. **Prove the decision.** Seed two projects and one choice. Ship the private
   list, detail, discussion notes and history with a versioned answer command.
   Replay a double click, a stale tab and an access change. Only one answer
   survives. Saving direction creates zero tasks.
2. **Close one real loop.** Add a single on-demand planning pass, one goal,
   one exact task approval and one run receipt. Test both [release modes](../README.md#run-tagged-tasks-with-codex)
   with a fake queue and local remotes. Pilot the Search example if accepted.
   Restart with no chat memory and explain what changed, why, how we know
   and what remains.
3. **Let it run between visits.** Add the interview, context refresh,
   background planning, fair allocation and digest. Pilot on remaining Soup
   work. Measure progress by the legacy read paths, writes and duplicate
   stores removed. Apply the [rollback checks](soup-workspace-rehearsal.md#operator-gono-go-checks)
   to the actual change. If a required input is unavailable, surface that
   blocker once and move on to another goal. Test a missed wake, duplicate planner,
   unavailable runner, exhausted budget and failed deployment.
4. **Delegate a bounded outcome.** First record what Oru *would* have queued
   and compare it with owner choices. Then allow an expiring grant for one
   goal, allowed change areas, release mode, spend and task limit. Enforce
   it against the candidate diff and checks. Oru can generate and assign
   further steps within it. Pause on ambiguity, revoke on demand and require
   fresh approval for access, destructive migrations or release policy changes.

After each pilot week, compare owner minutes per verified outcome, decisions
reopened, avoidable idle time with approved work waiting, and regressions.
Expand delegation only if attention falls without increasing rework. Any
unauthorized run or duplicate release stops expansion.

Use the same evidence to improve the harness. Record each project's commands,
UX conventions and architecture in the brief. Prefer capabilities already
in Effect, the shared UI and DevTools. Trial a skill or dependency on matched
tasks with and without it. Keep it when correctness, review effort or
delivery time improves enough to justify its cost. Feed the useful conventions
back into the next project's onboarding.
