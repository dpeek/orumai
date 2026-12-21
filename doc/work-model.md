# How Orumai represents work

**Proposal** · [Decisions roadmap](decisions.md) · [Vocabulary](../CONTEXT.md)

**Keep Goal as the name for a Task that describes an outcome and can
never be claimed by the runner.** Give Decision its own identity. One
answer can guide several Tasks, and an approval must apply exactly once
even if a Task takes several attempts. The first delivery loop can use
today's private goal storage.

The [first implementation](../README.md#from-a-goal-to-one-task) uses that
storage. A task proposal is a Decision. Approval creates one new Task and
History shows its latest Run. Binding existing Tasks, reauthorizing changed
work and retaining evidence across every attempt are still open.

## One change, from intent to evidence

A **Project** sets context, a **Task** describes an outcome, a **Document**
holds knowledge and a **Decision** asks for judgement. A **Run** records
one attempt at a Task. **Relationships** connect those records.

Imagine the owner adds one sentence to Orumai's Plan.

> Find everything I need to resume a project.

Oru reads the project brief and checks Search. It asks which files belong.
The owner chooses **Direct links only, opt in**. That saves direction.
Oru drafts “Add an Include project files option and preserve existing
saved searches” and asks **Queue one task and deploy after checks?**
Only approval queues work. If the rule was already settled, Oru skips
straight to the approval.

After delivery, History can show “Selected two projects sharing a file.
One result. Existing saved searches unchanged.” The owner can inspect
the checks, commit and release without having written a ticket.

## How work fits together

**Plan, backlog and inbox are views.** Plan groups outcomes by horizon
(Now, Next, Later). A backlog shows outstanding Tasks. Needs you shows open
Decisions. Filters can span projects. Each planning turn stays in one project.
Oru can propose workstreams, subtasks, fixes and maintenance using Tasks.
Horizon and child count confer no authority. Close an outcome when the
evidence meets its success criteria.

| Question | Relationship | Meaning |
| --- | --- | --- |
| Which project owns it? | Belongs to | One project per planned Task. |
| What does it help achieve? | Contributes to | A Task can help several outcomes. Preserve today’s goal links. |
| Where does it sit in a breakdown? | Part of | Add only when needed. At most one parent, same workspace and project, no cycles. |
| What must finish first? | Depends on | An unfinished prerequisite blocks readiness, even when canceled. |
| What else should I read? | Related | A symmetric link grants no access or execution rights. |

**Keep commitments stable.** Oru drafts briefs and designs in [linked
Markdown documents](../apps/web/src/server/planning-context.ts). For example,
“R1 · Show a file linked to both projects once” can live in a goal or a
linked Document. When it governs a change, capture its exact text, scoped
source and revision in the proposal. Tie proof to that version. Revising
R1 calls for fresh proof. Editing an incidental reference does not.

**Keep discussion with its subject.** Today each Decision belongs to one
Goal and retains its own replies. Extend the subject to a scoped Project,
Task or Document when needed. An interview is a sequence of Decisions.
Use project chat to explore ideas. A fresh agent resumes from the accepted
answers and current records. Chat text alone grants no authority.

## When to add a primitive

Require a durable identity, an independent lifecycle or audience, and a
rule existing records cannot enforce. Name the failure a test would catch.
For example, promote R1 when several projects must independently adopt
specific versions. Until then, a named statement and its evidence suffice.
The same test applies to standalone threads, recurring work and policies.

Storage is a separate choice. Leases and retries can have tables without
appearing in the product. This proposal adds **zero shared Soup kinds**.
[Publication](soup-item-kinds.md) requires every workspace reader to be
allowed to see the summary, identity and relationships.

## Build the first delivery loop

Start in the owner's private initial workspace. Keep the current
[goal storage](../apps/web/src/server/decision-tables.ts) behind Plan.

1. **Propose one exact change.** Extend the [Decision](../apps/web/src/decisions-contract.ts)
   with a typed action. The [planner](../scripts/task-runner/planning.ts)
   drafts scope, exclusions, prerequisites and checks. The runner reports
   the [release mode](../scripts/task-runner/project-scripts.ts) at the
   published commit. The Worker checks access to each [scoped reference](../apps/web/src/item-reference-contract.ts).
   Pin the repository, base branch and revisions of required inputs.
   Show the exact Task text and either **Queue for branch review** or
   **Queue and deploy after checks**. Unknown mode blocks approval.

2. **Approve once.** The [Decision module](../apps/web/src/server/decisions-store.ts)
   owns approval. Recheck the owner, access, proposal and required inputs.
   In one transaction record the actor, wording and permitted effect,
   create one Task or bind an existing one at its reviewed revision, attach
   prerequisites, link the outcome and assign Oru. Reuse the [Task module's
   writes](../apps/web/src/server/tasks-store.ts) inside that transaction.
   Concurrent approvals and retries for the same proposal revision yield
   one Task. Keep private discussion out of the Task.

3. **Carry authority through delivery.** Bind the approved Task revision
   to the [claimed Run](../apps/web/src/server/task-runs-store.ts). Check
   both assignment and ready-tag paths. Only runners that enforce the
   approval may claim planned work. At claim, [before push](../scripts/task-runner/workflow.ts)
   and before deployment, recheck authority, scope, repository, release
   mode and actual dependencies. A review approval can never permit deployment.
   [Dependency edits](../apps/web/src/server/task-run-dependencies.test.ts)
   can leave a Task revision unchanged. Hold changed work for review.
   Verify the exact candidate after every rebase or repair. Preserve
   checks, requirement results, commit and release outcome per attempt.
   The latest Run can be replaced. History derives receipts from retained
   evidence, even after a preview expires. Reconcile an uncertain push
   before retrying. Reconsideration can stop future work and preserves
   prior releases.

**Acceptance test.** Exercise both release modes with a fake queue and
local remotes. Replay a double click, a stale tab, revoked access, a changed
prerequisite and a runner restart. Require one authorized Task, no duplicate
release, and enough evidence to explain the outcome without chat memory.
The existing manual queue must still work independently.

## When to unify storage

Wait until Plan and Tasks need the same editing or hierarchy behaviour.
Today [task creation](../apps/web/src/server/tasks-store.ts) defaults the
assignee to the author. Copying goals as Oru-authored Tasks could start work.

First enforce a durable outcome role at queue discovery and claim, including
older clients and runners. Rehearse a backfill preserving IDs or an explicit
mapping, revisions, requirements, links and history. Compare visible records
and runnable queues before and after, including identical IDs across
workspaces. Keep private content out of shared sync. Maintain a single
writer and a rollback path. Leave goals private until these checks pass.
