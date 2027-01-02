# Orumai

A Bun workspace for the Orumai CLI, web app, and Chromium extension, with a Swift app for macOS. The web app and extension popup use Effect UI.

## Getting started

Use Bun 1.4.4 or newer. The dev launcher also uses Node.js for Alchemy. Node.js 24.11.1 is a supported version.

```sh
bun install
bun run dev
```

Open `http://localhost:1337/app` and sign in with `owner@orumai.test` and `orumai-local-dev-fixture-owner-password-v01`. The root `dev` command starts the local Cloudflare Worker and Vite together and watches both for changes. The first run applies migrations and seeds a small fictional workspace with Tasks, Decisions, Calendar, Mail, Contacts, Files, and Links. The task runner starts a separate seeded stage and signs its browser in as the same owner.

Ordinary restarts keep local edits. Stop the current server and use `bun run dev --reset` to start a fresh seeded workspace. The previous database stays on disk. For an empty database, use a [named stage](#run-the-full-web-stack-with-an-empty-database). For a production snapshot, use the [explicit restore workflow](#refresh-local-development-data).

Run `bun fmt` to format and `bun check` to type-check. `bun run test` runs Vitest on Bun with `@effect/vitest`, and `bun run test:watch` reruns tests as you edit. `bun run verify` formats files, then checks types and runs tests. `bun run build` checks production builds independently of the dev server.

### Run the full web stack with an empty database

From the repository root, use a fresh named stage and an unused port. In a workspace-write sandbox, put Alchemy's profile and local Worker registry in the checkout so their writes work.

```sh
bun install
mkdir -p .alchemy/home .alchemy/xdg-state
ALCHEMY_HOME="$PWD/.alchemy/home" XDG_STATE_HOME="$PWD/.alchemy/xdg-state" \
  bun run dev --stage clean_clone --port 18373
```

The root launcher starts the local Worker and Vite, applies the migrations to an empty local database, and provisions a local owner. Use a different stage name for another empty database. The launcher reuses the named stage's database on restart.

Open `http://localhost:18373/app/tasks` and sign in with `OWNER_EMAIL` and `OWNER_PASSWORD` from `.alchemy/clean_clone.env`. The Tasks page should show **No tasks yet**.

The runner opens Tasks in its signed-in browser. Automation that needs to sign in again can read `"$ORUMAI_SESSION_ENV_FILE"` inside a helper process and pass the commands via `batch --bail` on stdin with batch output suppressed.

```sh
"$ORUMAI_BROWSER" open "$ORUMAI_SESSION_URL/app/tasks"
"$ORUMAI_BROWSER" snapshot -i
```

The runner closes the managed browser and dev server when the task ends. For a dev server you launched locally, stop it with Ctrl+C. An automation that starts its own dev server should keep its supervisor alive, send `SIGINT` to the process group, and wait for Alchemy to stop its children.

### Checking D1 queries

Run `bun run orumai:verify` with the `sqlite3` CLI on your path. The shared
[D1 test adapter](apps/web/src/server/d1-test-adapter.ts) captures distinct
statements for each fixture schema. After the tests it prepares the reads
and writes with `EXPLAIN QUERY PLAN` at SQLite expression depth 100, including
statements whose errors the application handles. The check never replays
the writes. Only query variants exercised by tests are covered.

For an early warning at depth 90, run a focused suite with
`ORUMAI_D1_DEPTH_REPORT=1 bun run test apps/web/src/server/search.test.ts`.
If a query exceeds the limit, resolve the relevant rows once by key and
join them to the operation. Keep authority checks and mutations in the
same statement. Check the query plan and test both allowed and rejected
cases. A CTE on its own does not guarantee a shallower expression.

## Project details

Select a project in Tasks to see its description, repository, base branch,
active tasks and linked items. Choose **Edit project** to update the overview.
The optional description supports up to 8,000 characters of plain text.
For GitHub projects that support the runner, the instance owner can open
the existing conversation with **Project chat**.

Use **Create → Task** from a project to preselect it on the new task.
Filtering and sorting affect the active task table. **Recent task runs**
shows up to five of the project's most recently updated runs, taking the
latest run from each task, including completed tasks. In split view, selecting
a task opens it beside the table. Use the back arrow to return to the overview.

Choose **Link file** to link an existing document or uploaded file to the project.
**Link item** searches all supported types. Files appear once under **Files**
and other explicit links appear under **Related**.

## Decisions

Open **Search → Decisions** (`/app/decisions`) to work across projects.
Select one or more projects to filter all three views. The browser remembers
your selection. Opening **Decisions** from a project starts with that project.
Only the instance owner can use Decisions, for GitHub projects configured
with a base branch in their private initial workspace.

The open inbox updates as Oru finishes a proposal or another tab saves a
decision. It keeps your selection and unsent text. Returning to the page or
reconnecting checks for missed updates.

- **Plan** groups questions and linked tasks under a goal. Add an outcome
  and choose **Now**, **Next** or **Later**. A brief and one requirement per
  line are optional. **Add question** lets you write your own choices.
  **Edit goal** lets you change its status independently of the horizon.
  Use **Blocked** for an external dependency, **Achieved** for a delivered
  outcome, **Abandoned** to stop pursuing it or **Superseded** when another
  goal replaces it. Add a reason if useful. Only **Active** goals accept
  new planning and approvals. Changing status preserves History and does
  not cancel approved tasks. Reopen a goal by setting it to **Active**.
- **Needs you** shows task proposals and open questions. Choose an option, write an answer,
  discuss it with Oru, defer for 24 hours or decline. **Save direction**
  records the answer without starting a task or authorizing a release.
- **History** searches past choices and discussions. **Reconsider** reopens
  a question and preserves earlier answers. Approved tasks keep their original
  proposal, a link to the task and the latest run when available.

### Automatic planning for Orumai

In **Needs you**, choose **Enable automatic planning for Orumai**. The pilot
starts off. Oru checks for an eligible goal on startup, after changes and
reconnects, and every minute. It can plan while tasks are running. It starts
a read-only turn when at most one task is ready, and running and ready tasks
together take fewer than four slots. Blocked work doesn't count as ready.
The runner also checks for a free slot across local tasks and chats, gives
manual deployments priority and checks Codex usage before reserving a turn.

There is no daily cap. A single project lease prevents concurrent planners.
Failed turns can retry five minutes after the start. An abandoned lease
expires after eight minutes. After three failures or abandoned leases on
the same inputs, Oru waits for new evidence, a new published commit or
a pause and resume.

Oru looks first for blocked tasks and unconfirmed releases, then for stale
task proposals and gaps in delivery evidence. After a clean delivery it
can still look for the next useful change toward the goal.

Oru can propose one task for approval or ask a question when your choice
would change the work. Deferring keeps the proposal in place. Declining
suppresses the topic until its evidence changes. If the goal looks complete
or needs outside help, Oru can leave a note in **Plan**. Otherwise it can
stay quiet until the evidence or published revision changes. Automatic
planning never approves, queues or releases work.

Open a goal in **Plan** and expand **Backlog review** to inspect issues
without using a planning turn. Follow the links to the task, proposal or
History entry. Changing a requirement or restoring a removed one requires
fresh evidence. A branch review or deployment records what happened for the
reviewed version. Oru still needs to check the behavior against the code.
The review cannot edit a proposal, retry a task or mark a goal complete.

During a planning turn Oru can inspect up to five requirements missing
evidence after an implementation. It checks previously unreviewed requirements
first. In **Plan → Requirements**, expand a finding to see the reviewed commit,
summary and exact lines Oru read. A supported finding needs both implementation
code and a separate test.

For Orumai on `main`, the runner can also run four fixed Worker tests during
that turn. They cover concurrent planners, deferred and declined decisions,
manual planning during a pause, and delivery history. The runner uses a disposable
copy of the published commit, cached dependencies, an in-memory database and
a sandbox with no network access. Setup and tests share a 45-second budget.
Oru cannot select commands or supply test results.

Plan shows a **Worker test** result only when Oru cites a line inside that
test. **Passed** covers the named scenario. **Failed** flags an assertion
failure for review. **Unavailable** means the runner could identify the
scenario but could not confirm a result. Other findings show source evidence
alone. Only History records whether an approved task shipped.

A finding can be saved without adding anything to **Needs you**. Gaps and
inconclusive findings remain visible in Plan. The latest completed automatic
turn determines which revision is current. Earlier reviews remain labeled
with their commit, and a new requirement version starts without an inspection.

When planning is enabled, **Save direction** also requests next steps
by default. Clear **Have Oru plan next steps** to save just the answer.
Each follow-up uses a separate read-only turn, independent of the queue
check. Oru uses the saved answers and requirements for that goal.
Saving a direction cannot create, assign or release a task.

When a proposal stages a change that needs separate production approval,
Oru names the deferred operation in the proposal. After the preparation
ships, **Needs you** shows a production review linked to that task and
commit. A release held by the storage check also opens a review. Saving
the direction skips the automatic follow-up. The operator still needs
to approve the exact release.

**Pause automatic planning for Orumai** discards pending automatic results,
including plans requested with a direction. You can still choose **Plan next
steps** while paused or when the queue is full.

### From a goal to one task

1. Choose **Plan next steps** from a goal in Plan or a saved direction in
   History. Oru can draft one change or ask a question in **Needs you**.
   If there's already a proposal or question ready to review, open it there.
   If the goal looks satisfied, progress is blocked or no useful task remains,
   Oru leaves its reasoning and the inspected commit in Plan. A planning note
   pauses automatic planning for that goal. Edit it or request a fresh plan
   to revisit it. Only the owner changes the goal's status.
2. Review its scope, exclusions, requirements, acceptance checks and release
   target. The runner reads the published branch's `package.json`. Projects
   need `orumai:verify`. With `orumai:deploy` the action is **Queue and deploy
   after checks**. Otherwise it's **Queue for branch review**.
3. Approve to create one task assigned to Oru and linked to the goal. No
   `ready` tag is needed. Retrying the same approval returns the same task.
   History shows when prerequisites still need to finish or the approval
   needs review. If the approved task or its inputs change, check the
   existing task before requesting a fresh proposal. Each approval creates
   a new task.

Only the requirement versions explicitly in scope can receive a delivery
link. An enabling task may cover none. Older approvals kept the entire
goal as context, so History preserves those lists without giving them
delivery credit. A link records a branch or deployment. Check the actual
outcome before marking the goal achieved.

Try both paths in a fresh seeded workspace. Save a direction on the Atlas
search question, then approve the Pigment branch proposal and open the task
from History. The samples use placeholder repositories. Generating a new
proposal or running the task needs a configured repository.

Each request waits for a [runner](#run-tagged-tasks-with-codex) with planning
support. Oru gets a fresh read-only turn with the published base commit, the
goal, recent decisions for that goal, up to 50 task summaries and excerpts
from up to four documents linked directly to that project. Filtering the
inbox never combines project contexts. Review the proposed question or reply
here. Failed or expired requests can be retried from the goal or decision.
If Oru repeatedly fails to start an approved task, the original approval
returns to **Needs you**. A D1 expression depth error appears on the first
failure. Other errors appear after three attempts on the same revision.
Use the log reference to find the attempt in Worker logs or `oru runner logs`.
Keep the existing approval. Queue scans skip the failed revision for five
minutes after a depth error, 30 seconds after a temporary error or one minute
after an unknown error, so other tasks can start. The warning clears when
the claim succeeds or the task changes. If the database is unavailable the
Worker can log the failure even when it cannot store an inbox warning.

Roll out the D1 migration and Worker before updating the runner. Older
runners can still claim manual work but skip approved tasks. See the
[work model](doc/work-model.md) and [Decisions roadmap](doc/decisions.md).

## Related items

Open a project, task, document, uploaded file, tag or saved link and choose
**Link item**.
On a saved Files or Search view, expand **Related to this view** to find the
same action.
Pick a recent item or search by title.
Each item appears under **Related** on the other.
**Unlink** removes the connection from both sides and keeps both records.
Linking works within a single account. Assigning a task to a project and
linking it to that project are independent actions.

Choose **Tags** or **Links** in Search to browse without typing. You can
save either search as a view. Search by tag name or by words in a saved URL.
The **Tags** filter applies to files and tasks. Search remembers that filter
while you browse a type that can't carry tags.

Open a tag from Search or **Settings → Tags** to see every task and file
carrying it under **Tagged items**. **Related** shows explicit links. For
example, a Documentation tag can show the tasks that need documentation
and a separate link to a writing guide. Unlinking the guide keeps the tasks
tagged.

In Links, the title opens the website. Choose **Details** to see the URL,
save date and related items. Search and Related open this detail page,
where you can copy the URL or open the website.

## Task dependencies

On a task, choose **Add dependency** under **Depends on** to pick a
prerequisite. From the prerequisite, choose **Add blocked task** under
**Blocks**. Either action creates one link that you
can remove from either end. The picker excludes the current task, existing
links in that direction and choices that would create a cycle.

In Tasks, choose **Related to** (the link icon) and search for an item or a
Mail conversation. Selecting a task shows its direct prerequisites, the tasks
it blocks and any tasks explicitly linked to it. Selecting a project or tag
shows both assigned and explicitly linked tasks. Older saved views that
specify a relationship keep that restriction until you change the selection.

Use **Filters → Dependencies** to narrow a task list or saved view.

- **Ready to start** shows unstarted tasks with no unfinished prerequisites.
- **Blocked** shows active tasks with unfinished prerequisites.
- **Blocking active work** shows unfinished prerequisites of active tasks.

These filters follow the full chain, including tasks outside the current
view or project. A canceled prerequisite still blocks work. Remove the
dependency if that step is no longer needed. The runner uses the same
prerequisites when [choosing tasks](#run-tagged-tasks-with-codex).

## Collection views

Use **View options** in Files and Search to switch between a list and a table,
choose table columns, change the order or group results by type. Files starts
in date-added order and can also sort by name or last update. Search starts
with the newest matches and can sort by title.

Choose **Saved views → Save as new view…** to give the current query and
presentation a name and a permanent link. Views are private to your account.
Open the bookmark menu to return to a view, or choose **Views** in Search to
browse saved views across Files, Tasks and Search. Opening a view shows live
results and checks current access, including mailbox permissions.

In Search and Tasks, choose **Related to** (the link icon) to find workspace
items and Mail conversations in one place. Pick a conversation to find the
items linked to it. To look up the conversations linked to a task, select
**Mail** as the only result type in Search, then choose the task under
**Related to**. Switching into or out of Mail-only results clears the current
relationship filter. Private Mail relationships stay out of saved views and URLs.

To see all files linked to a project, open Files, choose **Related to** and
pick the project. Choose **Saved views → Save as new view…** to return to
that list as links change. In Tasks, open or create a task view, choose
**Related to**, pick a workspace item and select **Save**.

The filter matches direct links to one item in either direction, together
with the other filters on the view. It follows the selected item through
renames. If that item disappears, the filter shows **Unavailable item**
and matches nothing until you clear or change it, or the item returns.

In Files and Search, **Save changes** updates the current definition. If
another tab has changed it, you can save a copy with your edits. Renaming
leaves unsaved changes alone. Deleting a view removes its links and keeps all
the records it displayed. Saving changes requires a connection.

Tasks uses the same table with editable property cells, including in projects
and saved views. Related uses the same list with an Unlink action on each row.
See [Collection views in the style system](packages/ui/STYLE_SYSTEM.md#collection-views)
for the shared components and examples.

## Shared item index

Workspace Search, Tasks, Files, Links, Home’s recent tasks and documents,
project lists in Tasks and Chat, Tags settings, the link picker, saved views
and Related lists share the item model for projects, tasks, files, views,
tags and saved links. Each workspace has a separate index and cursor.
Search can combine results across authorized workspaces.
It searches each workspace locally when its replica covers the query and
requests results from the server for workspaces with gaps. Mail comes from
the server and appears alongside local results as it loads.

Open Search or select **Mail** with the search box empty to browse recent
conversations. Search matches every word in an item title or email subject.
Each conversation appears once, using the newest matching message from a
mailbox you can read. Search sorts the combined results and shows 50 at a
time as you scroll. The picker excludes the current item and its existing links
before taking the 50 most recent matches. Related lists show all linked items
in title order. Files and Tasks also check the full set of links, including
matches beyond the Search limit.

The browser restores a confirmed index from IndexedDB and requests changes
from `GET /api/items/changes?after=<version>`. Each page holds at most 256
changes and 192 KiB. The browser applies all pages before replacing the
confirmed index. Workspace notifications, reconnects and a 30-second check
while visible prompt another read. A failed download leaves the previous
index available. The server can also answer individual searches and Related
reads while the index is unavailable. Use `GET /api/search?relatedTo=<uuid>`
for direct matches. Writes require a connection.

D1 triggers keep one versioned key in `item_changes` for each item,
unordered link pair or directed dependency. Editing a key moves it past
the previous cursor. Deleting a key leaves a marker until account deletion
so a returning device can remove stale entries. Changing a link leaves both
item revisions unchanged. Only dependency links affect runner eligibility.
Mail search checks mailbox access on the server. Mail results and Vault data
stay outside this index.

`item_edges` stores one dependency from a task to its prerequisite. Send
`PUT` or `DELETE` to `/api/items/{taskId}/dependencies/{prerequisiteId}`.
Both tasks must belong to the current account. D1 checks for cycles during
the write, so even concurrent edits cannot create a loop. Cycle conflicts
return HTTP 409. Deleting a task removes its incoming and outgoing edges.
Project membership continues to come from the task's project assignment.

Projects retain their original IDs. Triggers on `task_projects` maintain
the corresponding `items` rows, including title changes and deletion.
Format 5 reads the description, repository URL, base branch and creation
time from the project record into the account's item index. Task summaries,
runner requests and chat channel records still exclude project descriptions.

On upgrade the browser keeps the confirmed cache available offline and
replays the feed from zero once a format 5 Worker responds. Only a complete
download replaces the cache. When sync fails, a project is missing from a
bookmarked URL or the index lacks complete details, the browser checks
`GET /api/task-projects`. Project reads and writes return the item cursor
in `x-orumai-items-version` so an older response cannot overwrite an edit.
If an older Worker confirms a write without a cursor, the browser requests
a fresh project list to reconcile it.

Tags and saved links retain their UUIDs and original write APIs. Triggers on
`tags` and `links` maintain item titles from names and URLs.
Pre-existing tags have no recorded date,
so their initial timestamp is zero and Search leaves the date blank. Legacy
keys that aren't UUID v4 stay in the source tables. A duplicate item ID in
the same account aborts the write or backfill.

Use the [Soup item migration guide](doc/soup-item-kinds.md) to add a kind.
The [item catalog](apps/web/src/items-contract.ts) defines which summaries
all readers of a workspace may see. All registered kinds support **Related**
within that workspace. Task dependencies require a task at each end.

Saved views have an `items` row of kind `view` and a `saved_views` row with
the typed definition. Files and Search send revision-checked edits to
`POST /api/views`. Existing Tasks URLs and `/api/task-views` use the same
records and retain the Tasks table, filters, sort choices and deletion undo.

The [mirror retirement migration](apps/web/drizzle/20261225020753_retire_task_view_mirror/migration.sql)
drops `task_views` and its eight triggers together. Saved views, including
hidden rows and Undo receipts, stay in the canonical store. Use a Worker
that reads shared saved views after this migration. The audit also supports
older backups with the mirror intact.

## Workspace rollout

The first migration promotes existing Teams to Workspaces in place. The
`teams` and `team_memberships` tables remain the single roster so the preceding
Worker can keep creating teams, editing names and managing members and
invitations during rollout. Existing team IDs, name revisions, owners,
memberships and pending invitation IDs retain their original values.

The migration gives every account its own initial workspace, including the
instance owner and disabled accounts. The unique `account_initial_workspaces`
association preserves the workspace ID through renames and additional
memberships. An account insert creates the association and workspace in the
same statement. A pending account invitation gets a workspace on redemption,
when the account is created.

### Share a workspace

In **Settings → Workspaces**, open your initial workspace to review and create
its shared area. The area starts empty and only you can access it. Your existing
items and default captures stay in the private area, including captures from
older clients, the extension and CLI. Choose the shared area when creating
content you want members to see. You can also create a standalone workspace.

Open the shared area or a standalone workspace, enter an existing account's sign-in email and
confirm access to all existing and future workspace content. **Send
invitation** lets the recipient review and accept from Home or **Settings →
Workspaces**. A pending invitation can be canceled. **Add member** grants
access immediately. Use account invitations first if the person has no login.

A member with content access can edit ordinary workspace items. Shared
results appear alongside private ones in Home, lists and Search. Use the
account menu to filter workspaces. Checking all of them clears the filter.
Review the destination when creating a record or uploading a file. A task
assigned to **Workspace owner** belongs to the owner's My tasks. Personal
saved views remain private. This release leaves shared saved-view editing
disabled. Contacts, Mail, Calendar, Chat and Vault retain their separate access
rules. The initial workspace and its shared area have the same permanent owner.

The legacy Teams API continues to serve existing clients.
A database trigger rejects direct adds and invitations to the private area of an
initial workspace from the preceding Worker as well. Account deletion checks the owned
workspaces before cleanup. An accepted member, including a disabled member,
or any workspace item blocks deletion. An empty, sole-owner workspace can
be removed as part of intentional account erasure. Pending workspace invites
grant no access and are removed with an erased workspace.

Workspace authorization takes the actor from the verified session and the
workspace ID from the route or the `X-Orumai-Workspace-Id` header on a route
that supports workspace selection. If both are present, they must agree.
An omitted selector resolves through the actor's original
`account_initial_workspaces` association. Invalid and inaccessible IDs return
an error. Workspace Settings sends `X-Orumai-Items-Account` as an expected
account check so a tab with an earlier sign-in cannot act as the new account.
Workspace writes recheck live access in the statement that commits the change.
Owners manage membership. A member needs an accepted membership and a
separate grant for item access. Existing roster entries keep their previous
access. For an existing member, the owner can confirm the email again with
**Add member**. Legacy membership routes do not create item grants. A
workspace role grants no instance administration, repository configuration
or runner access. The [workspace rehearsal and rollback guide](doc/soup-workspace-rehearsal.md#rollout-and-rollback)
covers revocation and recovery without deleting shared content.

To roll back the Worker, leave the additive migration applied. A preceding
Worker can list an account's initial workspace as a team owned by that account.
The database still provisions workspaces and enforces the membership and
deletion guards. The preceding Worker reports a generic failure for guarded
deletions. Preserve the associations on rollback so that accounts created
during the overlap keep their workspace IDs when rollout resumes.

## Tags in the shared item index

Search and **Settings → Tags** derive the tag list from all tag items in
the account, including tags outside the current search results. The browser
stores each tag once, with assignments on the tagged items.

The browser sends `x-orumai-items-format: 5` on every page of changes.
Formats 2 through 5 skip historical tag catalog keys before paging. For older
clients the server builds the extra catalog entry from the same change as the item
and keeps both entries on one page. Historical keys remain available for
deletions that predate tag items.

The migration preserves `tags`, `item_tags` and existing change history.
It repairs missing tag items, stale titles and missing publication keys.
An ID collision or a tag item without a matching source tag stops the
upgrade for inspection. Tag edits in the initial workspace still advance
the live Tasks and Files version counters used by the shared feed.

Run `bun --no-env-file scripts/audit-tags.ts /path/to/snapshot.sqlite`
before and after the single tag feed migration. Use a snapshot that already
has tag items. Pass `--sql` instead of a path to print the read-only query
for D1. The report contains counts only. Investigate collisions, orphan
items and dangling assignments before rollout. Missing items, stale titles
and missing keys should drop to zero after migration. Any of these findings
returns exit code 1. Legacy source IDs are reported separately and left
intact.

The final page of a full or changed download reports `tagsComplete: false`
if tag names, IDs or publication keys disagree. The browser also checks
for dangling tag assignments. Search can fetch filter choices from
`GET /api/tags` when the catalog is incomplete. Settings uses the same
fallback if sync fails. A successful edit includes the tag's item version
so Settings can display it immediately and accept a newer edit once sync
catches up.

## Saved links in the shared item index

The web Links screen derives its entire collection from the account's
confirmed item index. It orders links by their original save time and
filters URLs locally. It opens no separate Links sync connection and
writes no separate Links cache. The browser still clears legacy cached
URLs on sign-out and account changes.

On a full or changed download, the server checks both directions between
`links` and the corresponding items. It compares ownership, IDs, normalized
URLs, original save times and publication keys in the same database read.
The final page carries `linksComplete`. An idle poll keeps the previous
decision. For example, an existing non-UUID link makes the shared list
incomplete for that account. The browser falls back to `GET /api/links`
when coverage is incomplete or item sync fails. A missing item never
initiates a delete. A successful sync can resume serving the list once
it catches up with the HTTP response.

Browser session responses from the Links HTTP API carry the account's
`x-orumai-items-version` read in the same transaction. Confirmed writes
remain visible while the item feed catches up. Scoped clients retain
their original response format. Writes from the browser, CLI, extension
and MCP continue to go through the existing Links service.

Writes use the `links` table and publish through the item feed. To check the
projection, run
`bun --no-env-file scripts/audit-links.ts /path/to/database.sqlite`.

### Signed-in Effect UI routes

Links uses a typed [route definition](apps/web/src/links-route.ts) to parse list
and detail URLs in `workspaceRouteFor` and print the corresponding anchors.
The signed-in shell handles those anchors, direct loads, and browser history
through its existing navigation flow. A route that needs workspace items can
call [`routeItems`](apps/web/src/signed-in-route.ts) with the shell's Soup model
and an optional source. The source includes the access revision so a retired
grant cannot serve a route's data.

The [Links view](apps/web/src/links-view.ts) shows how to pass a schema-backed
projection into Effect UI and emit typed interactions to the shell. The shell
reuses its Create dialog, draft reload check, notifications, and session-expiry
handling. The Links reducer retains confirmed writes while the Soup feed catches
up. [Search](apps/web/src/search-view.ts) uses the same typed host boundary for
navigation, filters, results and detail navigation. Links, Files and Tasks use
it when `searchCollectionFor` resolves a Search-backed collection. The shell
keeps the collection URL, workspace scope and selected item, and supplies the
existing mail and workspace detail panes and editors.

[Calendar](apps/web/src/calendar-view.ts) uses the same host boundary for date
navigation, the schedule, the calendar sidebar and management forms. The shell
owns Calendar replica data, permissions and mutations. The Effect UI view sends
typed selection and editor interactions to the existing Calendar reducer.

[Mail](apps/web/src/inbox-view.ts) passes mailbox and folder navigation, list
results, the conversation reader, and compose through the same boundary. The
signed-in shell can open the composer from Create on any screen. The inbox
reducer owns pagination, read state, and authoring drafts, and carries mailbox
scope into compose and reply. The list keeps its filters and pages when a
conversation opens.

## Files in the shared item index

Files, the document creation dialog and Home’s recent documents share
the same list. Format 3 added file revision, creation time, media
type, size, preview type and whether the file is an authored document.
The normal list sorts by creation time and then ID, both descending.
Document bodies, object keys, images and pending uploads stay outside the
item feed. Previews and downloads use the existing content APIs.

Each complete download checks file metadata against same-account item rows
and their change keys. The final page includes `filesVersion`, the existing
`file_changes.version` used by document and preview caches. A null version,
missing metadata, incomplete tags or an unavailable item feed makes the
browser use `GET /api/files` while Files or Home needs it. A partial item
download cannot delete a file or clear a cached body. A successful write
returns `x-orumai-files-version` from the same D1 batch so a slower snapshot
cannot replace the edit.

The migration adds missing publication keys and publishes revision changes
even when two writes have the same timestamp. It leaves files, documents,
tag assignments and object storage intact. The web client no longer reads
or writes `orumai-files-index` or connects to `/api/files/sync`. It still
clears legacy account caches on sign-out and account changes.

Run `bun --no-env-file scripts/audit-files.ts /path/to/snapshot.sqlite`
on a migrated snapshot. Pass `--sql` to print the read-only query for D1.
It reports counts only and exits with code 1 for incomplete accounts or
invalid counters. A missing counter alone is valid at version zero.
This checks metadata only. Object storage needs separate backup and
restore checks.

## Tasks in the shared item index

Tasks, the task editor and Home read the same confirmed task list. Format 4
adds the description, revision, creation time, status, priority, due date,
author, assignee, project ID and public details of the latest run. Runner
claim credentials and attachment bytes stay outside the index. Lease
renewals use workspace notifications and `GET /api/tasks/run-leases`.
Changes to visible run progress publish the task again.

The browser uses cache version 5 for both task and project details. The
server echoes the requested format for formats 4 and 5 on each page. If
the format changes during a download the browser discards the partial result
and retries from the last confirmed cursor. It also replays from zero when
upgrading from a server that supplied only summaries.

The final page carries `tasksVersion` from `task_changes`. The editor keeps
confirmed writes visible until the list reaches the version returned with
the write. A missing version, incomplete task or tag data, or a failed
download activates `GET /api/tasks/collection` while a task list is needed.
The fallback assembles pages from a single version in memory and stops when
the shared feed recovers. The browser caches screenshots separately in the
item database as they load. Only a complete task list can prune screenshots
based on changed descriptions or removed tasks.

The migration adds missing publication keys for valid task and project IDs
and triggers for edits and run changes. It preserves tasks, projects, runs,
attachments and version counters. Current browsers no longer open a Tasks
sync connection or store task snapshots in `orumai-tasks`. Account cleanup
still clears legacy data on sign-out and account changes.

Run `bun --no-env-file scripts/audit-tasks.ts /path/to/snapshot.sqlite` on a
migrated snapshot, or pass `--sql` to print the read-only query for D1.
The report contains counts only. Incomplete accounts and invalid counters
give exit code 1. A missing counter at version zero and live runner leases
are informational. Check attachments and backups separately.

## Retired sync services and integrity checks

The old Links, Tasks and Files sync endpoints return HTTP 410. Reload an
older tab to start using the shared feed. The Worker sends workspace
notifications and no longer delivers snapshots to these Durable Objects
or schedules retries. The [delivery column migration](apps/web/drizzle/20270101220836_retire_task_file_delivery_columns/migration.sql)
removes `projected_version` from `task_changes` and `file_changes`.
The HTTP lists and shared feed continue to use the live `version` counters.

The `SavedLinks`, `FilesIndexReplica` and `TasksReplica` Durable Object
namespaces have been retired. Account deletion cleans up private records
and files and disconnects sessions through `INBOX_UPDATES`. Use builds
that read the shared feed. D1 and R2 backups cover authoritative records
and files. They cannot restore the obsolete copies.

Run the combined audit against a migrated SQLite snapshot or production D1.
It checks Tasks, Files, Tags, Links, Projects, saved views and Contacts in one
read-only snapshot. Local audits validate saved-view definitions and publication
keys on mirrored and fully retired schemas. When the mirror is present, the
audits also check its parity. The output contains counts only. Use `--sql` to
inspect the aggregate query used for mirrored production databases.

```sh
bun --no-env-file scripts/audit-soup.ts /path/to/migrated.sqlite
bun --no-env-file --env-file=.env.production scripts/audit-soup.ts --production
```

Exit code 0 means all checks passed. Code 1 flags gaps or invalid counters.
Code 2 means the audit could not run. Tasks and Files audits validate the
live D1 `version` counters and work on snapshots with or without the retired
`projected_version` columns.
Verify backups, attachments and object storage separately.

The [Soup workspace rehearsal](doc/soup-workspace-rehearsal.md#verify-the-combined-soup-audit)
describes the local depth-limit regression and how to record a live check.

For ownership migration, use the read-only workspace audit against a local
SQLite snapshot. It checks initial-workspace mappings, scoped references and
change keys, and compares counts and keyed fingerprints before and after
projection. The [Soup workspace rehearsal](doc/soup-workspace-rehearsal.md)
covers the fixture, backup and restore, and rollout checks.

Use Workers Observability to count requests since a UTC timestamp. Add
`--until` to close the window or `--version` to limit it to a Worker UUID.

```sh
bun --no-env-file --env-file=.env.production scripts/sync-usage.ts --since 2026-12-14T06:02:55Z
```

The report separates release probes, legacy sync checks, WebSocket upgrade
attempts, item changes and HTTP list reads. New browsers mark fallback
requests with `x-orumai-items-fallback: 1`. Unmarked reads can include older
browsers and other API clients. An upgrade request alone cannot confirm a
successful subscription.

Zero logged requests can miss existing connections, gaps in retention and
sampled traffic. Requests to the retired endpoints can come from older
tabs that need a reload.

## iPhone Home Screen icon

Orumai supplies a single white spiral on a black tile for Safari's **Add to Home
Screen**. To verify an icon update, install from Safari and check the tile in
both Light and Dark Home Screen appearances without reinstalling. On an iPhone
with the previous icon installed, reopen the web app after the update and check
the tile again. If it still shows the old artwork, remove the Home Screen web
app and add it again from Safari. Automatic refresh of existing installations
still needs verification on the affected iOS version.

## Mobile mail notifications

Orumai can be installed as a PWA and receive private new-mail alerts while closed.
To enable delivery on a deployment:

1. Run `bun run push:keys` once and store the printed `PUSH_PUBLIC_KEY` and
   `PUSH_PRIVATE_KEY` in that stage's environment. Keep the private key secret
   and both keys stable across deployments.
2. Set `PUSH_SUBJECT` to a contact URI such as `mailto:mail@dpeek.com`.
3. Run `bun run deploy` to apply the migration and publish the Worker and PWA.
4. On iPhone/iPad (iOS 16.4+), use Share → Add to Home Screen, open Orumai from
   its icon, sign in, and choose **Settings → Notifications → Enable notifications**.
   Supported desktop/Android browsers can also opt in.

Only live incoming mail creates alerts. Imports, sent mail and read/archive
changes do not. Alerts contain no sender, subject or message body. Tapping an
alert opens that message in All Mail, preserving the destination through sign-in.
The service worker caches only a static offline page; reading mail requires a
connection.

Subscriptions belong to the browser session. Signing out removes that session's
server subscriptions and unsubscribes the current browser. Expiry, password/email
changes and account revocation stop delivery; sign in and enable notifications
again. Settings checks both browser permission and server registration.

Push work is committed atomically with the mail index, delivered immediately,
and retried by a one-minute cron with exponential backoff and `Retry-After`.
Recovery scans recognize live mail from R2 metadata. Jobs expire after 24 hours;
404/410 push endpoints are removed. A stable notification tag reduces duplicates
if a push provider accepts a request but its response is lost. Delivery is
at-least-once, not an exactly-once guarantee. Provider acceptance also does not
prove that a phone displayed the alert.

Before switching the primary mail address, test on the actual phone: locked and
closed-app delivery, tapping the correct message, reauthentication, lost
connectivity, disabling/re-enabling notifications, and confirming that imports
produce no alerts. Automated tests cover the outbox, encryption, retry/revocation,
registration authorization, permission handling and service-worker navigation.

## iCloud mail inventory and sample import

Run the read-only inventory from a terminal:

```sh
bun run mail:inventory --user 'your-login@icloud.com'
```

Enter an [Apple app-specific password](https://support.apple.com/102654) at the hidden prompt. Use the iCloud IMAP login associated with the mailbox, which may differ from a custom-domain address such as `mail@dpeek.com`. The command connects to `imap.mail.me.com:993` with TLS. It does not save the password, fetch message bodies, change flags, or write to Orumai.

For a noninteractive audit, put these values in the root `.env` (already ignored by Git), set its permissions with `chmod 600 .env`, and run `bun run mail:inventory`:

```dotenv
ICLOUD_IMAP_USER=your-login@icloud.com
ICLOUD_IMAP_PASSWORD=your-apple-app-specific-password
```

Bun loads `.env` automatically. `--user` overrides the environment login. The command uses the environment password when present and otherwise prompts in an interactive terminal. Credentials and raw server errors are never printed; connection progress and classified errors go to stderr, and the JSON report goes to stdout. These variables are used by the local inventory, sample and export commands; snapshot replay does not need iCloud credentials.

The JSON report lists every folder, its special-use role and how it was identified, UIDVALIDITY, message count, raw message bytes, and unread/flagged/deleted counts. Sizes include attachments. All addresses sharing the iCloud account are included; the report does not filter by `To` address. Totals count folder copies, not deduplicated messages. Failed or changing folders are marked incomplete and produce a nonzero exit code; rerun to reconcile them.

The server's `ingestRawMail` service in `apps/web/src/server/mail-import.ts` accepts original RFC 822 bytes and validated source metadata. A source identity is `(account, mailbox, UIDVALIDITY, UID)`; use a stable account identifier, including the provider. Callers explicitly map a source folder to Inbox, Archive (`folder: "inbox", archived: true`), or Sent. Preserve custom folders and source flags in the metadata until their UI mapping is decided. Do not map Trash, Junk or Drafts into Inbox automatically.

The service reserves an import receipt, writes the original to R2 conditionally, and completes the receipt atomically with D1 indexing. Retrying identical source bytes resumes pending work or skips completed work, preserving subsequent Orumai read/archive/deletion changes. Different bytes for the same identity are rejected. A changed UIDVALIDITY starts a new identity namespace; cross-folder copies and reset epochs are not deduplicated by Message-ID. Original dates survive reindexing, and Sent imports retain their original MIME data and threading headers.

To evaluate real mail locally, start the isolated sample stage:

```sh
bun run mail:dev
```

Keep that terminal running. `mail:dev` starts Alchemy in local mode with stage `mail_sample`, applies the migrations, and serves Orumai at the URL it prints (normally `http://localhost:1337`). It creates local sign-in credentials in `.alchemy/mail-sample.env` with permissions `600`; use its `OWNER_EMAIL` and `OWNER_PASSWORD` to sign in. It does not inherit production domain, email routing, sending, or authentication configuration.

In another terminal, with the iCloud credentials in the root `.env`, run:

```sh
bun run mail:sample --mailbox personal
```

The runner selects recent mail from `INBOX`, `Sent Messages`, and `Archive`, aiming for ten messages per folder and expanding matching Message-ID/References/In-Reply-To threads across those folders. It never selects Junk, Deleted Messages or Drafts. The sample is bounded to 100 messages and 100 MiB total, with a 25 MiB per-message limit; a thread that exceeds a bound is excluded as a whole. Thread completeness is limited to the three scanned folders and usable threading headers.

The first run saves the chosen UIDs, original dates, flags and folder mappings in `.alchemy/mail-import/mail_sample/plan.json`. Subsequent runs use that exact plan, check UIDVALIDITY, skip completed receipts **before downloading**, and retry unfinished messages one at a time using `BODY.PEEK[]`. The receipt and D1 index are committed together after the original bytes reach R2. Failed/missing/changed messages produce a nonzero exit code; rerun after fixing a transient error. A UIDVALIDITY change requires reviewing the source and creating a new sample plan. Each completed run writes `report.json` beside the plan. Both files are private and git-ignored; report totals count messages, while the UI groups conversations.

`--stage <stage>` supports another already-initialized local Alchemy stage. The runner rejects remote resources and plans for a different account or stage. Changing the folder mapping requires a deliberate new plan; the default command does not grow the sample when new iCloud mail arrives. This is a test import, not ongoing mailbox synchronization.

## Portable mailbox snapshots

Export once, then replay the saved originals while changing parsing or folder mapping:

```sh
bun run mail:export --out .mail-snapshots/icloud
bun run mail:import --snapshot .mail-snapshots/icloud --dry-run
```

Export reads all messages in `INBOX`, `Sent Messages` and `Archive`, across every address in the iCloud account. Junk, Deleted Messages and Drafts are excluded. It opens folders read-only and downloads original RFC 822 bytes with `BODY.PEEK[]` using at most three connections. No mail is sent, moved, marked read or deleted. Files are private (`600`, directories `700`) and `.mail-snapshots/` is git-ignored; snapshots contain the mailbox itself, including attachments, so keep copies private too.

The version-1 format contains:

| File                        | Purpose                                                                                                                       |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `inventory.json`            | Frozen folder/UID selection, UIDVALIDITY, IMAP dates, flags and expected byte sizes. No Orumai folder mapping or credentials. |
| `messages/<source-id>.eml`  | Unchanged original MIME bytes, including attachments.                                                                         |
| `receipts/<source-id>.json` | Per-file checksums and sizes for resuming an interrupted export.                                                              |
| `manifest.json`             | Completion marker, inventory checksum and checksums for every original. Written only after the entire selection is saved.     |
| `export-report.json`        | Counts and any failed source IDs from the last completed export attempt.                                                      |

Source IDs hash `(account, mailbox, UIDVALIDITY, UID)`. This preserves folder copies; it does not deduplicate by Message-ID. A snapshot freezes each folder's UID range and metadata when inventoried, not one transaction across the entire mailbox. Later arrivals are excluded. Missing or changed source messages prevent completion. Rerun the same export command to verify and reuse completed files; partial files are downloaded again. Once complete, rerunning verifies the snapshot offline. Use a new output directory for a later snapshot. A hard-killed process can leave `.export.lock`; remove that lock only after confirming its recorded process has stopped.

Dry-run verifies the manifest, every original's checksum and all folder mappings without connecting to iCloud or opening a destination. The default mapping is `scripts/mail/icloud-mapping.json`: Inbox → Inbox, Sent Messages → Sent, Archive → archived Inbox. Pass `--mapping <json>` to supply another mapping; each source folder needs an explicit mapping or `{ "skip": true }`.

For a fresh local replay, keep this development environment running:

```sh
bun run mail:dev --stage mail_replay --port 1338
```

Then import in another terminal:

```sh
bun run mail:import --snapshot .mail-snapshots/icloud --stage mail_replay --mailbox personal
```

Sign in at `http://localhost:1338/app` with `OWNER_EMAIL` and `OWNER_PASSWORD` from `.alchemy/mail_replay.env`. The importer requires an explicit local stage and destination `--mailbox`, verifies the entire snapshot before writing, and stores a per-message report in `.alchemy/mail-import/<stage>/<mailbox>/<snapshot-id>-report.json`. Failed messages make the command exit nonzero. Repeat the command to resume; completed receipts are skipped, preserving subsequent read/archive/deletion changes. The local adapter reports messages over 25 MiB as unsupported; their originals remain in the snapshot.

After every selected message has imported successfully and threading is finished, a one-time completion policy marks inactive conversations complete. A conversation qualifies when its latest incoming **or sent** message is strictly older than 30 days, none of its incoming messages is unread, and none of its messages has the source `\\Flagged` flag. The cutoff is fixed at the snapshot's `createdAt` minus 30 days, so retries and imports on another machine make the same age comparison. Deleted messages are ignored; conversations containing mail outside this import are protected. Existing complete conversations stay complete.

The policy, cutoff and per-conversation reasons are recorded in D1's `mail_import_completions` table and the local import report. Decisions and archive updates commit atomically. Retrying a completed import returns its recorded decisions without changing subsequent user choices or reopening/completing conversations again. A failed or partial import never runs this step. Dry-run displays the policy; conversation decisions require the destination's completed thread index. This is an import policy, not an ongoing auto-archive rule.

Folder mappings are recorded separately from the snapshot and bound to the destination. Orumai can reopen archived members while merging them into an active Inbox conversation; the final completion policy runs after those merges. The original folder metadata remains in the snapshot and import receipts. To change mappings, reevaluate completion rules or evaluate changed parsing, replay into a fresh destination mailbox. Do not edit the inventory or original files: their checksums are part of the format. The same snapshot can be copied to another machine without iCloud credentials.

### Import through the deployed API

Deploy the import adapter and its `mail_import_runs` migration before uploading. First validate the snapshot and adapter limits offline:

```sh
bun run mail:import --snapshot .mail-snapshots/icloud --server https://orumai.app --mailbox personal --dry-run
```

Authorize a dedicated import credential through the browser, then upload:

```sh
bun apps/cli/src/index.ts auth login --mail-import --server https://orumai.app
bun run mail:import --snapshot .mail-snapshots/icloud --server https://orumai.app --mailbox personal
```

The browser approval grants `mail:import` for 24 hours. This permission allows importing originals, reading import receipts, and completing eligible imported conversations in mailboxes owned by the signed-in owner. It grants no Links access; ordinary Links CLI credentials grant no import access. Login replaces the CLI's saved credential for that server. Use `oru auth logout` (or `bun apps/cli/src/index.ts auth logout`) after importing to revoke it. An expired credential can be replaced with another import login before resuming. Automation may supply `ONEAPP_IMPORT_TOKEN` through the environment instead of the CLI credential store; do not put tokens in command arguments or commit them.

The runner validates every original checksum before contacting the destination. HTTPS is required except for loopback development URLs, redirects are rejected, and the server verifies explicit mailbox ownership. The first request pins the snapshot, checksums, mapping and expected message metadata to an immutable server-side plan. Each upload must match that plan's size and checksum. The adapter currently supports 25 MiB per message, 5,000 selected messages, and a 1 MiB plan; unsupported snapshots stop before uploading.

Rerun the same command after an interruption. Completed receipts skip uploads and preserve subsequent mailbox edits. Transient failures retry automatically; changed bytes or mappings stop with a conflict. Conversation completion runs only after every planned message has a matching completed receipt, and reuses the snapshot's fixed completion cutoff. Reports and destination configuration are stored in `.alchemy/mail-import/remote-<origin-sha256>/<mailbox>/`. `--server` and local `--stage` are mutually exclusive; `--dry-run` never connects to either destination.

### Mailbox ownership and identities

Mail belongs to a mailbox, and each mailbox has an explicit owning account. The initial mailbox is `personal`; the migration assigns existing messages, threading keys, preferences, scans and import receipts to it without changing message IDs or original bytes. The browser still selects this mailbox and requires the existing single owner. Other app features are not yet isolated for multiple users.

Mail queries and operations use a `MailDatabase` with an explicit mailbox ID. Import identity is `(destination mailbox, source ID)`, so replaying the same snapshot into another mailbox creates an independent copy. The original snapshot remains destination-independent. Local import reports and mapping configuration live under `.alchemy/mail-import/<stage>/<mailbox>/`. Legacy receipts migrate into `personal` and still prevent duplicate imports.

`mail_inbound_routes` stores the exact addresses that receive mail and their destination mailboxes. New environments start with zero routes. Add each receiving address explicitly in **Settings → Mail**, including the owner's sign-in address if it should receive mail. The Worker rejects unassigned envelope recipients. The configured receiving domains are also the domains used for Cloudflare ingress.

`mailbox_addresses` holds outbound send-as permissions. Reply All excludes saved receiving and sending identities for the current mailbox. Outgoing mail requires both mailbox permission and support from the configured transport.

The personal mailbox retains its original R2 keys, including legacy timestamp keys. Additional mailboxes use `mailboxes/<mailbox-id>/` prefixes. Bucket adapters restrict listing, reads, attachments, writes and deletion to that namespace. WebSocket updates and background scans/cleanup are also mailbox-scoped. New deliveries preserve their envelope recipient separately; historical imports leave it unknown when the original export does not supply it.

## Workspaces

| Workspace        | Run or build                                                                                                                                                                       |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/cli`       | `bun run --filter @orumai/cli dev` runs from source. The build produces `apps/cli/dist/oru` for the current platform.                                                              |
| `apps/web`       | `bun run --filter @orumai/web dev` starts the local web app. The static build goes to `apps/web/dist`.                                                                             |
| `apps/extension` | `bun run --filter @orumai/extension build` builds the popup and manifest. In `chrome://extensions`, enable Developer mode and load `apps/extension/dist` as an unpacked extension. |
| `apps/apple`     | `bun run apple:dev` opens Orumai Dev. See the [Apple app guide](apps/apple/README.md) for Mac and iPhone setup.                                                                    |
| `packages/core`  | Shared, runtime-neutral TypeScript imported by all three apps.                                                                                                                     |
| `packages/ui`    | Shared controls and StyleX theme for the web app and extension.                                                                                                                    |

## macOS app

On macOS 14 or later, use `bun run apple:install` to build the signed daily app from this checkout. Open `~/Applications/Orumai.app` and keep that copy in your Dock. It loads `https://orumai.app/app`. Press **⌘R** to reload web changes. For native updates, quit the app, run `bun run apple:update` to build the deployed revision, then reopen the app. Use `bun run apple:rollback` to restore the previous installed build.

`bun run apple:dev` opens **Orumai Dev** against the local Worker in a separate app with its own browser session, Keychain group and AutoFill provider. Quit just Dev before rebuilding native changes. See the [Apple app guide](apps/apple/README.md) for signing, local development and iPhone setup.

Choose **Vault** in the web app navigation or press **⌥⌘V** to browse and edit items in the main window. Use **Orumai → Settings…** (**⌘,**) to set up device verification for AutoFill and refresh system suggestions. The Mac app uses your web session and keeps no separate offline vault. Sign out in the main window to remove local AutoFill enrollment.

On iPhone, run **OrumaiMobile** in Xcode. Sign in once in the web workspace. Touch and hold the Home Screen icon and tap **AutoFill Settings** to enable Face ID or Touch ID for the provider. Save vault edits before switching apps, as the vault locks in the background. See [iPhone setup and upgrade notes](apps/apple/README.md#iphone-vault-and-autofill).

Logins with a supported **TOTP seed** show a rotating verification code in the web vault. On macOS 15+ and iOS 18+, choose **Refresh Suggestions** in Orumai’s AutoFill settings to make codes available for matching websites. See [credential providers](apps/apple/README.md#credential-providers) for formats and matching rules.

The macOS build bundles the static [Orumai icon](apps/apple/Orumai.icns). Open the [spiral explorer](doc/brand/spiral-explorer.html) in a browser to revisit the settings used for the mark.

## Local production backups

Install `age` and `sqlite3`. Generate an age identity once and keep a recoverable copy of it separately from the snapshots. The capture command uses the public recipient.

```sh
age-keygen -o /path/to/oneapp-backup.agekey
age-keygen -y /path/to/oneapp-backup.agekey

CLOUDFLARE_ACCOUNT_ID=<account-id> bun run backup:capture \
  --worker orumai --recipient <age-public-key>
```

Capture uses the same Cloudflare profile or API token as deployment. It reads the deployed Worker's bindings to find D1 and the Inbox, Sent, ProfilePhotos, VaultFiles, and FileUploads buckets. The token must be able to read Worker bindings and R2 objects and export D1. Cloudflare can pause D1 queries during an export. Run captures in a quiet window. [D1 export API](https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/export/) · [R2 object API](https://developers.cloudflare.com/api/resources/r2/subresources/buckets/subresources/objects/)

Snapshots default to `~/.local/share/oneapp/backups`; use `--out` to select a local volume. The command publishes a new encrypted directory after checking database integrity and all referenced objects. Each directory contains the D1 SQL, the R2 buckets, and a manifest with the D1 bookmark, object keys, HTTP and custom metadata, and SHA-256 checksums. The D1 export includes the migration history and production account state. Keep deployment configuration and Worker secrets separately recoverable.

```sh
bun run backup:restore --snapshot /path/to/snapshot \
  --identity /path/to/oneapp-backup.agekey --out /path/to/new-restore-directory
```

Restore works offline and verifies checksums, SQLite integrity, foreign keys, and object references. The new output directory contains plaintext `database.sql`, a usable `database.sqlite`, and the recovered object bodies. Use its `manifest.json` to map numbered files to their bucket keys and metadata. Keep the restore on a private volume. This workflow recovers the data files for inspection or import into a fresh deployment.

### Restore to a fresh Cloudflare stage

Import into an empty D1 database with the target Worker isolated and its scheduled jobs and email disabled. Preserve the `__alchemy_migrations` table and its rows, then apply pending repository migrations after the import.

1. Rebuild the SQL import from the verified restore. Create tables in foreign-key dependency order and create indexes before inserting rows, so foreign keys can resolve referenced unique keys. Insert parent rows before their dependents and recreate triggers after the bulk load to avoid replaying their side effects.
2. Load rows whose literal `INSERT` would exceed D1's 100,000-byte statement limit through short parameterized queries with bound values. Preserve dependency order for those rows as well. At cutover, `mail_import_completions` and `mail_import_runs` each had one oversized row, and both tables could be loaded after the bulk import. [D1 limits](https://developers.cloudflare.com/d1/platform/limits/)
3. Compare the imported rows to the verified SQLite restore and run `PRAGMA foreign_key_check`. Restore all five R2 buckets using the manifest's keys and metadata, and verify object checksums before routing traffic to the stage.

### Refresh local development data

```sh
bun run dev:pull
bun run dev --stage prod_snapshot
```

`dev:pull` uses the newest completed backup in `~/.local/share/oneapp/backups` and the age identity at `~/.config/oneapp/backup.agekey`. Use `--snapshot <directory>` or `--identity <file>` to override either. The pull verifies and decrypts the backup locally, applies branch migrations to a temporary copy, then loads application records and R2 objects into the snapshot stage. Resolve any migration-history error by restoring the original applied migration files and adding forward migrations.

Sign in with the local credentials in the environment file printed by the launcher. The Vault uses its original master password. Local dev uses local sessions and device connections, with outbound mail, push, and scheduled maintenance disabled. Restored data persists under the private `.alchemy/` directory.

Ordinary restarts reuse the current data, including local edits. A successful pull updates the snapshot selected by `bun run dev --stage prod_snapshot`. Earlier copies remain on disk.

## Cloudflare production

The production URL for `OneApp/production` is `https://orumai.app`. The former `OneApp/preview` stage was retired after the cutover.

The Alchemy stack deploys the Effect UI web app and Effect API to one Worker. It creates a D1 database per stage, applies the committed Drizzle migrations, and provisions the owner through Yielded Auth.

Use a private, Git-ignored `.env.production` with permissions `600`. `.env.example` lists the deployment settings. Keep the production session and OAuth signing keys and web push key pair stable across deployments.

```sh
oru runner --deploy-main
```

Use this command for manually published changes or to retry the current `origin/main`. The managed runner handles this request through its publication and release queues. If it is stopped, the command takes the same runner lock for one foreground deployment. Both paths verify a fresh checkout of the remote commit and invoke `orumai:deploy`. Orumai’s deploy script uses the named `cf` profile locally. For token authentication, supply `CLOUDFLARE_API_TOKEN` in the production environment file and omit `CLOUDFLARE_AUTH_PROFILE`. A fresh stage gets its own Worker and database. `OWNER_EMAIL` and `OWNER_PASSWORD` are required only for the first provisioning of a database. Subsequent deploys use the existing owner in D1, including any email or password changes made in Settings. Use separate credentials for separate stages. Local `alchemy dev` sessions keep their emulator state in `.alchemy/state`. Cloud deployments share encrypted state in the account’s Cloudflare `alchemy-state-store` Worker. The store uses a Durable Object and Cloudflare Secrets Store. Run deploys to the same stage one at a time; this version’s Cloudflare store does not provide a deployment-wide lock. Keep `.alchemy/` private: it caches state-store credentials. A fresh checkout uses the same remote state after authenticating to the same Cloudflare account.

For a named `cf` profile, deployment refreshes the OAuth token if it would
expire within the 30-minute release window. If the profile cannot supply a
token that lasts through that window, deployment stops before Alchemy runs.
An explicit API token without a profile is used as supplied.

After confirming the new SHA, the release script signs a request to
`/api/health/replicas` with a per-release key. The Worker reads the owner's
item feed from D1 starting at zero, validates each page and checks the
project, task, file, link, tag and contact lists. It returns only health flags.
The release fails if the feed is unreadable or a list is incomplete.

### Storage changes requiring approval

The Orumai runner checks the full Git diff from the live Worker to the
candidate. It holds automatic releases that drop D1 tables or columns
in active migrations or remove or change existing Durable Object bindings
in `alchemy.run.ts`. Routine task approval cannot clear the hold.

For a separately approved change, review the exact commits and confirm
the affected writes are paused and the backup covers them. From the
runner's source checkout, use the full live and candidate commit IDs.

```sh
bun --no-env-file scripts/approve-cutover.ts "$LIVE_SHA" "$CANDIDATE_SHA"
oru runner --deploy-main
```

The verified manual release consumes the matching private, single-use
`.alchemy/approved-cutover.json` before Alchemy runs. If either commit
changes, inspect the new diff and replace any obsolete approval after
review. Check integrity and the affected workflows before resuming writes.

If Cloudflare rejects authentication during deployment, check `deploy.log`
for the live SHA and Worker version comparison. When a new Worker version
is serving the target SHA, the script also checks the signed item feed.
Alchemy may still have unfinished configuration work, so the runner keeps
the release open for investigation and blocks automatic retry and repair
publication. After checking the profile and live state, use
`oru runner --deploy-main` to reconcile the current remote commit.

Use the same authentication wrapper for Alchemy maintenance commands:

```sh
bun --env-file=.env.production scripts/alchemy.ts state list OneApp/production
bun --env-file=.env.production scripts/alchemy.ts plan --stage production
bun --env-file=.env.production scripts/alchemy.ts logs --stage production --resource Web --since 1h
```

For a new Cloudflare account, provision the remote store once with `bun --env-file=.env.production scripts/alchemy.ts state bootstrap` before an unattended deployment. The deploy credential needs access to the state-store Worker and Secrets Store in addition to the application resources; set `CI=true` so missing state infrastructure fails rather than being provisioned implicitly. [Alchemy’s state-store documentation](https://alchemy.run/state-store/) describes credentials and bootstrap behavior.

Alchemy attaches `orumai.app` as the production Worker's Custom Domain, and Cloudflare manages DNS and TLS. For other stages, set `APP_DOMAIN` to attach a custom hostname or leave it unset to use the stage's `workers.dev` URL. [Cloudflare Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)

Set `ONEAPP_EXTERNAL_AUTH_SECRETS=true` for an existing Worker whose `AUTH_SECRET` and `MCP_OAUTH_SECRET` bindings are managed directly in Cloudflare. This keeps their values out of the deployment environment.

Alchemy onboards `orumai.app` for Cloudflare Email Sending and limits the production account binding to `team@orumai.app`. Invitations, password resets, verification codes, and account change emails use this sender. Invitation and reset links use the hostname where they were requested. For a non-production stage, set `ACCOUNT_EMAIL_ZONE_ID` to the Cloudflare zone ID for its `APP_DOMAIN` to enable account email from `accounts@APP_DOMAIN`. [Cloudflare Email Sending setup](https://developers.cloudflare.com/email-service/get-started/send-emails/)

The production stack configures an Email Routing catch-all for each of `dpeek.com`, `orumai.app`, and `winterpeek.com`. Each catch-all points to `orumai`. The stack removes the apex null MX for `winterpeek.com` before Cloudflare provisions the Email Routing MX records.

The production Workers Builds token needs access to manage the Worker's Custom Domain and to manage Email Sending on `dpeek.com`, `orumai.app`, and `winterpeek.com`. The Email Routing setup also uses **Zone Read**, **Zone Settings Write**, **Email Routing Rules Write**, and **DNS Write** across the production mail zones.

The Worker looks up the full SMTP envelope recipient in D1. In **Settings → Mail**, the instance owner can add an exact address on a configured domain and edit its address name, receiving domain, or destination mailbox inline. For example, add `support@orumai.app` and `orders@orumai.app` with different destination mailboxes. Renaming or deleting a rule stops delivery to the old address, and users can explicitly add it back. The migration preserves active rules and removes disabled rules so those recipients stay blocked. The instance owner can open their mailboxes from Mail or Mail settings.

Alchemy enables Email Sending for all three mail domains. The Mail transport accepts sender addresses on configured domains whose sending setup Cloudflare reports as active. Mailbox and caller permissions govern who can send. Personal sends from `mail@dpeek.com` by default.

After the production build, sign in at `https://orumai.app/app` and check that the workspace loads. Use test recipients to verify that invitations and password resets arrive from `team@orumai.app` and that their links open on `orumai.app` and can be redeemed. Confirm the From address on verification codes and email change messages. Send a message from Personal to confirm delivery from `mail@dpeek.com`.

Confirm all intended production recipients have explicit rules before cutover. After the build, verify the catch-all and apex MX records on all three domains. Send test mail to two exact addresses on the same domain that point to different mailboxes and open both mailboxes in Mail. Send to an unassigned `dpeek.com` address and check that the Worker rejects it and Personal receives no message. Confirm the edited address and destination persist after the next build and that a deleted address still rejects mail.

Open **Mail** (`/app/mail`) to browse Inbox conversations by their latest incoming message. Open a conversation to read the selected message and expand earlier emails and sent replies. Select **Back** to return to the folder’s list.

**Contacts** (`/app/contacts`) holds people and companies. Choose **Add contact**, then select **Person** or **Company**; company contacts can have email addresses, website domains and a logo. Contact details use `/app/contacts/<id>`.

Automatic sender appearance uses the visible From address and headers. Transactional mailbox tokens (including tagged invoices and product-prefixed no-reply addresses), delivery subdomains such as `email` and `messages`, shared mailboxes, and organization names favor a company/service icon. Public-suffix parsing distinguishes real subdomains from suffixes such as `co.uk` and private hosting tenants. Named people at institutional subdomains and personal mail providers remain personal unless stronger delivery or transactional signals apply. Named employees at company domains are not automatically companies. These are heuristics; explicit sender overrides and saved person/company contacts take precedence. Cached appearances are rebuilt from original headers when the rules change, preserving mailbox state.

Mail loads remote images through the server after displaying the message. Likely tracking pixels (tiny or hidden images and known tracking URL patterns) are blocked before fetching; successful downloads are cached for seven days. The proxy hides browser credentials and the client IP, but a recipient-specific image URL can still reveal the first open. The message’s **More actions** menu offers **Load blocked images** and **Show plain text**; the latter replaces the HTML view and offers **Show formatted email** to switch back. These choices reset when you open another message. Fetches are limited to public HTTP(S) destinations, validated raster formats, 24 unique images, 1 MiB per image, 8 MiB downloaded per request, and eight seconds; HTML image embedding shares a 5 MiB budget with inline attachments. CSS background images remain blocked.

The Orumai vault and Bitwarden clients request website icons from Orumai at `/icons/<hostname>/icon.png`. On a cache miss, the Worker tries the site’s HTTPS favicon and checks its homepage for icon links. It serves raster icons and caches successful lookups for seven days and misses for one hour. IP literals and private DNS addresses are blocked. The web vault shows a generic icon for protected logins and when no website icon is available. Icon requests contain the login hostname, which can appear in Cloudflare’s Worker request logs.

Cloudflare stores invocation logs and traces at 100% sampling and groups recurring errors in Workers Issues. Query strings are redacted from request URLs in telemetry. Open **Workers & Pages → orumai → Observability** to inspect production logs and traces. [Cloudflare Query Builder](https://developers.cloudflare.com/workers/observability/query-builder/) also documents the telemetry API.

Open `/app` at the URL printed at the end of the deploy and sign in with the configured email and password. Under **Links** (`/app/links`), enter an HTTP or HTTPS URL and press Enter. Use **Delete** next to a saved link to remove it. **Settings** (`/app/settings`) opens Account, with separate pages for Notifications and Clients.

In **Settings → Account**, request a code to verify the current email or use your current password to set a new one. Password changes sign out all browser sessions and send a notice to the verified address when email sending is configured. New passwords must have at least 15 characters. For breach screening, the server sends the first five hexadecimal characters of the new password's SHA-1 hash to [Pwned Passwords](https://haveibeenpwned.com/API/v3#PwnedPasswords) and matches the returned hashes locally.

Use **Change email** in the same panel to enter the new address and your current password. The code must be confirmed within five minutes in the session that requested it. Orumai then switches the sign-in address, signs out browser sessions, and sends a notice to the previous address.

**Forgot password?** on the sign-in screen sends a single-use link to the verified sign-in address. It expires in five minutes and can be opened in another browser or on another device. Submitting a new password signs out all browser sessions. Sign in again with the new password.

### Pilot accounts

The instance owner can issue invitations and disable pilot accounts from the repository root. Pass the intended stage's origin explicitly. Set `ORUMAI_OPERATOR_EMAIL` to the owner's current sign-in address and pipe the current password from a secret source on stdin.

```sh
printf '%s' "$owner_password" | bun run pilot:account invite recipient@example.net --origin "$stage_origin"
printf '%s' "$owner_password" | bun run pilot:account disable "$account_id" --origin "$stage_origin"
```

The invitation command prints the account ID and expiry. The stage emails the recipient a link that verifies their address when they use it to set a password. A link expires after 24 hours and can be used once. Issuing another invitation supersedes an unused link for the same address. Disabling the account preserves its records, signs out its browsers, and revokes its CLI, extension, and MCP access.

On a loopback test stage, pass `--dev-env` with the local sign-in file and `--local-link-file` with a new path to receive the test link in a private file. Verify the owner and the invited user on the test stage before inviting the production recipient. Exercise Tasks, tags, attachments, Files, Markdown, and Links from both accounts, including direct URLs, search, downloads, workspace refresh and reconnect, and supported clients. Confirm the pilot cannot access Mail, inbound routes, Vault, or the task runner. Test invitation expiry and reuse, then disable the test pilot and confirm its sessions and connected clients lose access while the owner remains signed in.

`GET /api/health` is public. The web app uses a session for `GET /api/me` and for reading and changing links.

After a schema change, generate a migration with `bun run db:generate --name <change>` and commit the resulting files in `apps/web/drizzle`. Alchemy applies them on the next deployment.

## CLI

After installing workspace dependencies, run `bun link` from the CLI package directory to put `oru` on your PATH. The link runs the TypeScript source directly with Bun. For a standalone binary, run `bun run --filter @orumai/cli build`.

```sh
cd apps/cli
bun link
oru auth login
oru links add https://example.com/
oru links list
oru links list --ids
oru links delete <id>
oru auth logout
```

`oru auth login` defaults to `https://orumai.app`. Pass `--server <url>` for a different deployment.

Run `oru auth login` to start sign-in. The CLI opens a browser approval page and waits for your decision. Check that the code on the page matches your terminal, then choose **Connect CLI**. The request expires after five minutes. Use `--no-browser` to print the approval link for use on another device and `--name <label>` to name this device.

CLI login grants `links:read` to list links and `links:write` to save and delete links. For the workspace owner it also grants `tasks:run` for `oru runner`. The CLI stores one token in your OS credential store via `Bun.secrets`, keyed by server origin. Logout revokes the active token, and you can revoke any device’s token from the web app.

## Chrome extension

Run `bun run --filter @orumai/extension build`. In Chrome, open `chrome://extensions`, turn on **Developer mode**, and choose **Load unpacked**. Select the `apps/extension/dist` directory.

To switch an existing unpacked installation to `orumai.app`, rebuild and select **Reload** on Orumai in `chrome://extensions`.

Open Orumai from the Chrome toolbar and select **Connect extension**. Approve the requested access in the Orumai tab, signing in first if needed. One connection lets the owner save tabs to Links and read encrypted vault logins, including authenticator setup keys. Pilot accounts can save tabs to Links.

On an HTTPS sign-in page, open Orumai, unlock with your vault master password and select **Fill** for the matching account. Check the hostname shown above the accounts. The extension fills the visible sign-in fields and leaves submission to you. If the site asks for a verification code on the next screen, open Orumai and select **Fill** again. Chrome generates the code locally. The setup key stays in the extension.

Fill checks the saved website checksum and matches the exact HTTPS origin, including the port. It respects more restrictive saved URL rules. It skips embedded frames, ambiguous forms, new passwords and forms that submit to another origin. **Copy username** and **Copy password** remain available for manual entry, including older logins without a website checksum. Items that require master password confirmation still prompt before each action.

Older combined connections keep working for passwords. To enable verification codes, choose **Disconnect**, then **Connect extension** and approve access to encrypted authenticator setup keys. Reloading the extension alone keeps your existing permissions.

Use **Disconnect** in Chrome or **Settings → Clients** in Orumai to revoke the connection. If you previously connected Links and Vault separately, connect once after updating the extension. Approval replaces your previous grants for that Chrome installation and account.

To check a local build, set `ORUMAI_CHROME` to the Chrome for Testing executable (tested with version 159) and run `bun --no-env-file --install=fallback scripts/check-extension-fill.mjs` from the repository root. The check uses a temporary profile, simulated HTTPS pages and a disposable encrypted vault. It exercises the toolbar permission with the built manifest unchanged.

## MCP

Orumai serves Streamable HTTP at `https://orumai.app/mcp`. The `links:read` scope exposes `list_links`, which returns links newest first with a `nextOffset` for paging. The `links:write` scope exposes `save_link` and `delete_link`.

Register the server with Codex:

```sh
codex mcp add orumai --url https://orumai.app/mcp
```

Codex supplies its client ID automatically through its OAuth client metadata. Approve access in your browser. If the approval page doesn't open, run `codex mcp login orumai`. Start a new Codex session to use the tools. Existing registrations can continue to use their configured name, such as `oneapp`. For a setup that used `ONEAPP_MCP_TOKEN`, remove that MCP registration and add it again with the command above.

Orumai requests approval for `links:read`, `links:write`, `tasks:read`, and `tasks:write` by default. To add Tasks to an existing connection, run `codex mcp login <connection-name>`, approve access in the browser, then start a new Codex session.

For read-only access to both features, request the read scopes.

```sh
codex mcp login orumai --scopes links:read,tasks:read
```

`tasks:read` exposes `list_tasks`, `get_task`, `get_task_attachment`, `list_projects`, and `list_tags`. Search projects by name to find their IDs, repository URLs, and base branches. The task list defaults to active tasks and supports title, status, priority, assignee kind, project ID, tag ID, and due-date filters. Combine `status: "not-started"` with `unblockedOnly: true` to match **Ready to start**. Ordinary backlog reads include blocked tasks by default. Omit `projectId` to include tasks across projects and projectless tasks, or pass `null` for projectless tasks only. Both task reads include the project, tags, actors, latest run, and screenshot metadata. `get_task` also returns the Markdown description. Pass the task ID and attachment ID to `get_task_attachment` to view the screenshot as a native MCP image. List tools return `nextOffset` for paging.

`tasks:write` exposes `create_task`, `update_task`, `delete_task`, `create_tag`, and `upload_task_screenshot`. Pass the task's latest `revision` when updating or deleting it. Deletion permanently removes the task and its screenshots. Set `projectId` to assign a project or pass `null` to clear it. Use `addTagIds` or `removeTagIds` to change tags on an existing task. Omitted update fields keep their values. A UUID `requestId` lets a client safely retry task creation.

To make **Deploy** depend on **Build**, call `update_task` with Deploy’s `id` and `revision` and pass `addDependencyIds: [buildId]`. Use `removeDependencyIds` to unlink prerequisites. `get_task` then shows direct prerequisites in `dependsOn` and direct dependents in `blocks`, each with ID, title, status, and URL. Dependency-only edits keep the task revision unchanged. When you edit fields and dependencies together, they succeed or fail together.

### Inline task screenshots

`upload_task_screenshot` stages one PNG or JPEG of up to 5 MiB. Send the local bytes as standard padded base64 in `base64`, together with `attachmentId` (a UUID), `filename`, `altText`, and a `target` of either `{ mode: "new", requestId }` or `{ mode: "existing", taskId }`. The tool returns `attachment`, `expiresAt` in Unix milliseconds, and a ready-to-paste `markdown` image block. Staging expires after one hour. Retry an upload with the same target, attachment ID, filename, and bytes. If it has expired, stage it with a fresh attachment ID and use the new block.

From Codex, capture the files with Agent Browser and run the local Bun helper from the repository root. Open the approval link it prints and connect with your Orumai account. Pass `--origin` for a local stack. The helper reads and encodes the files in memory, sends structured `tools/call` requests over Streamable HTTP, and prints one metadata receipt per file.

```sh
bun run agent-browser screenshot /tmp/overview.png
# Navigate to the view that shows the checklist result.
bun run agent-browser screenshot /tmp/checklist.png

request_id=$(bun -p 'crypto.randomUUID()')
overview_id=$(bun -p 'crypto.randomUUID()')
checklist_id=$(bun -p 'crypto.randomUUID()')
bun --no-env-file scripts/upload-task-screenshots.ts --request-id "$request_id" -- \
  /tmp/overview.png "$overview_id" "Desktop overview" \
  /tmp/checklist.png "$checklist_id" "Checklist result"
```

For a new proposal, pass the same `requestId`, the title, the finished description, and `status: "in-review"` to `create_task`. For example, use the two receipts to place the images on either side of the checklist.

```js
const description = [
  "The overview shows the new layout.",
  overview.markdown,
  "Check the review controls at the bottom of the page.",
  "- [x] Confirm the checklist is visible",
  checklist.markdown,
].join("\n\n");
// create_task({ requestId, title: "Review the updated layout", status: "in-review", description })
```

The first image appears between the paragraphs and the second follows the checklist. If an upload fails, retry it or omit its block to submit the text. If the create response is lost, retry `create_task` with the same request ID.

For an existing Not started or In review task, use `--task-id` in the helper or `target: { mode: "existing", taskId }` in the tool. Stage the screenshots first, then call `get_task` and insert the returned blocks into its latest description. Send `id`, `revision`, and the revised `description` in one `update_task`. Omit `status` and `assignee` to preserve them. On a revision conflict, reread `get_task`, merge your image blocks into the current text, and retry with its new revision. If the task moves to In progress, the staged screenshots cannot be added while it has that status.

### Other MCP tools

Files requires an explicit `files:read` grant. Request it with `codex mcp login orumai --scopes files:read`, approve access, and start a new Codex session. Include any other scopes you want to use on the same connection.

- `search_files` filters by filename substring (`query`) and exact tag name (`tag`, case-insensitive). Results include tags and a browser URL. Results default to 50 per page, up to 100. Pass `nextOffset` back as `offset` with the same filters.
- `get_file` returns metadata by file ID. Set `includeContent` to read PNG, JPEG, GIF, and WebP as native MCP images, or UTF-8 plain text, Markdown, CSV, TSV, and JSON as text. Inline content is available for files up to 1 MiB. Text previews are limited to 32 KiB and report `truncated` when more text is available. Use the file URL to open larger files, PDFs, and other unsupported formats in Orumai.

Calendar requires an explicit `calendar:read` grant. Request it with `codex mcp login orumai --scopes calendar:read` and include any other scopes you want on the connection. After approval, start a new Codex session.

- `list_calendar_events` takes local `start` and `end` dates (YYYY-MM-DD, end exclusive, up to 31 days), an IANA `timeZone`, and an optional `calendarId`. It returns calendar IDs and names, overlapping event occurrences in chronological order, and a Calendar URL. All-day times are dates and timed values are UTC timestamps. Pass `nextOffset` as `offset` with the same filters to continue. `incomplete` indicates that some occurrences could not be expanded.

Mail reads require an explicit `mail:read` grant and use the same mailbox access as the web app. Invited accounts can read their assigned shared mailboxes. To search Mail and create or review tasks from the same connection, request these scopes and approve the new grant in your browser. Start a new Codex session after approval.

```sh
codex mcp login orumai --scopes mail:read,tasks:read,tasks:write
```

- `search_mail` browses All Mail by default. Filter with `subject` words, an exact `participantEmail`, inclusive UTC dates in `onOrAfter` and `onOrBefore` (YYYY-MM-DD), a `view` (`all`, `inbox`, `archive`, `sent`, or `noise`), or conversation `status` (`all`, `read`, or `unread`). Each conversation is represented by its newest matching message, which may be an older reply. Search uses message metadata. An `incomplete` value in `indexCoverage` means results may omit mail still being indexed.
- `get_mail_thread` takes a `messageId` and returns incoming and sent messages from oldest to newest. Both paged tools default to 10 results and allow up to 20. Pass `nextCursor` back as `cursor` with the same filters or message ID.
- `get_mail_message` takes a `messageId` and returns plain text and attachment details. Check `textStatus` for `complete`, `truncated`, or `unavailable`. Mail reads preserve unread status. Add the message's `url` as a Markdown link in a task description to open that message in Orumai.

Request `mail:triage` alongside `mail:read` to review and archive conversations. The owner can use `set_mail_archived` in their mailboxes and `set_mail_read` to change the read state of an incoming message. Invited accounts with **Read** and **Manage shared mail** on a shared mailbox can use `set_mail_archived` there. Personal remains private to the owner.

- `set_mail_archived` takes the `latestIncomingId` from `search_mail` or `get_mail_thread` after you review the conversation. Set `archived` to `true` for **Mark done** or `false` for **Move to Inbox**. If a new incoming reply arrives, review the conversation again before retrying. If the ID matches more than one readable mailbox, the tool returns an ambiguity error. Archive changes preserve each reader’s unread state.

Access tokens refresh automatically within the 30-day grant. Open **Settings → Clients** in the web app to revoke a grant.

### Run tagged tasks with Codex

Set up Bun, Git, Node.js 22 or newer, the [`oru` CLI](#cli), and the Codex CLI on an always-on machine. The runner needs Git credentials and a commit identity for `origin`. Codex needs its own login or `CODEX_API_KEY`. From an Orumai checkout, run the following commands.

```sh
bun install --frozen-lockfile
oru runner --configure-browser /path/to/chrome-headless-shell
oru auth login
oru runner --dry-run
oru runner
```

In a terminal, `oru runner` starts a service if needed and follows its log. Other terminals and checkouts attach to the same runner for this user and state directory. Ctrl+C detaches only that terminal. When Codex sets `CODEX_THREAD_ID` or either input or output is redirected, the bare command prints status without starting the runner.

| Command | Behaviour |
| --- | --- |
| `oru runner start` | Start in the background or show the existing runner. Use `--server <origin>` for another saved login. |
| `oru runner status` | Show PID, uptime, version, checkout, server, active tasks, chats and deployments. |
| `oru runner logs` | Print recent service logs, even after shutdown. |
| `oru runner stop` | Stop claiming work and wait for active sessions and releases to finish. |
| `oru runner restart` | Build from the running service’s checkout, drain and replace it. When stopped, start from the current checkout. |
| `oru runner --once` | Claim one real task in the foreground with the managed runner stopped. |
| `oru runner --dry-run` | Check eligibility without claiming tasks or starting the service. |

The first start compiles the runner into the private state directory. Its version shows the checkout’s commit and a `-dirty` suffix for local changes. Restart to apply runner changes. Keep the source checkout available for Git and deployment settings. macOS uses an on-demand launchd job in the current login session. Other Unix systems use a detached process. Start again after logout or a crash. The OS releases the lock when the process exits. A live older runner without a control socket must exit before the service can start.

For runner development, use temporary state and config directories and a loopback test queue with fake credentials. The normal state directory and saved login control real work.

The runner deploys to Cloudflare using the private production environment file. It defaults to `.env.production` in the runner checkout. Set `ORUMAI_DEPLOY_ENV_FILE` to use another path. The runner keeps that file and Alchemy state out of task sandboxes. See [Cloudflare production](#cloudflare-production) for credential setup. Keep automatic Workers Builds disabled for the production Worker so a push has a single deployer.

Approve CLI login as the workspace owner. Run `oru auth login` again if you signed in before runner access was added. `oru auth login --no-browser` prints the approval URL for a machine without a browser. The runner uses the CLI's active server and saved token. Use `oru runner --server <origin>` to select a different saved credential. A service can supply an approved credential through `ORUMAI_RUNNER_TOKEN`, which uses `https://orumai.app` unless you pass `--server`. Revoke CLI credentials under **Settings → Clients**.

Assign a **Not started** task to a project and either add the `ready` tag or assign it to **Oru**. The runner checks tagged tasks first and skips blocked work in both queues. **Dry run** shows the next eligible task per project. **Once** attempts one task across all projects and waits for pending publications. The managed runner runs up to four implementation sessions per project with one queue subscription. Each claimed task gets a fresh clone of its base branch.

The [runner policy](scripts/task-runner/model-policy.ts) sets the Codex model,
reasoning effort and speed for each turn, including resumed conversations.

| Work | Model | Reasoning | Speed |
|---|---|---|---|
| Routine project chat | GPT-6.2 Sol | Medium | Ultrafast |
| Routine planning, discussions and implementation | GPT-6.3 Astra | Medium | Fast |
| Goal discovery, architecture, code and delivery reviews, diagnostics | GPT-6.3 Astra | High | Fast |
| Complex implementation and deployment recovery | GPT-6.3 Astra | High | Fast |
| Exceptional implementation | GPT-6.3 Astra | Extra high | Fast |

Oru estimates complexity in the proposal itself. Older proposals and manually
created tasks default to routine. When a failed task is eligible to run again,
its next implementation moves up one reasoning level, capped at Extra high.
This does not requeue a task or change approval requirements. Recovery still
has a single attempt. Planning uses the goal, decision and review information
already in the request to choose an effort level. An explicit opening request
such as “Review the diff” or “Design the storage architecture” can also
select High for a chat turn or a new goal. No separate model call is needed.

The service log records a `model-turn` event for each Codex turn with the
requested profile, duration, success and available token counts. For planning
and chat, success means Codex completed the turn. For implementation and
recovery, the event also appears in the task's `run.jsonl` with a retry flag.
Check its publication and deployment events for the final delivery outcome.

To run a sequence, opt in each step and use **Depends on** to connect it to
the previous step. Every prerequisite must be **Complete**, including
earlier steps in other projects. You can include a manual step by leaving it
unassigned and without the `ready` tag. In continuous mode, completing work
or removing a dependency wakes the project queues. Independent tasks can
still run in parallel.

The runner checks the chain again when claiming a task. Edits made after
that claim affect future claims and leave the current run alone. A successful
deployment releases the next step when it marks the task complete. Failures,
cancellations and **Published for review** leave dependent work blocked.
For a review branch, merge the changes and mark the task complete when
the next step can start.

The runner discovers the workspace's GitHub projects at startup. It uses each project's remote and base branch. For Orumai's repository, it uses the runner checkout's origin so existing Git authentication continues to work. Restart the runner to load new projects or changed project settings.

Projects define a required `orumai:verify` script and an optional `orumai:setup` script in `package.json`. Setup runs in the agent checkout and again in the clean verification checkout. Verification runs the project checks and must exit successfully before the runner can publish the commit.

The runner reads `package.json` from the project's published base-branch checkout when it starts each task. If that manifest defines `orumai:deploy`, the runner pushes the verified commit to the base branch and deploys it. Projects without the script publish a new `codex/` branch and show **Published for review** with a branch link in Task Activity. Review and merge the script through the project's normal workflow to enable deployment on subsequent tasks.

Optional per-project settings live in `$XDG_CONFIG_HOME/orumai-task-runner/projects.json` or `~/.config/orumai-task-runner/projects.json`. Set `ORUMAI_RUNNER_PROJECTS_FILE` to choose another path. Each key is an Orumai project ID. Set `checkout` to use a local checkout's Git remote and transport. Relative paths are resolved from the settings file's folder.

To keep Pigment's SSH remote, point its project setting at your Pigment checkout.

```json
{
  "6d3c6247-ca4e-4175-bfbc-a4e7f5ca7ed6": {
    "checkout": "/path/to/pigment"
  }
}
```

The runner runs `orumai:setup` if present and `orumai:deploy` in a fresh checkout of the confirmed release commit. A deploy script should wait for its own success checks before exiting. Orumai's script deploys with Alchemy and confirms the live SHA and Worker version. Pigment's script uses Cloudflare's `cf` CLI, which requires Node.js. Configure each deployment CLI's credentials on the runner host.

```sh
oru runner --dry-run
oru runner --once
```

Codex commits locally and uses the runner's commands from the task checkout.

- `bun --no-env-file "$ORUMAI_WORKFLOW" fetch` joins the FIFO publish queue after the candidate is committed. Activity shows **Waiting to publish** while an earlier candidate holds the slot. Once the slot opens, Fetch refreshes the local mirror and Codex fetches and rebases onto the base branch in its checkout.
- `bun --no-env-file "$ORUMAI_WORKFLOW" verify` runs the package scripts on the clean candidate commit in a separate checkout. The task shows **Running checks** during the command and **Agent working** when it finishes. The full output is saved in `verify.log` alongside `run.jsonl`. The agent checkout's setup output is saved in `setup.log`.
- `bun --no-env-file "$ORUMAI_WORKFLOW" publish "Summary"` waits for the preceding runner release, checks the claim and verified commit, and attempts a fast-forward push to `origin/main`. If main advances, Codex can fetch, rebase, resolve conflicts, and verify again in the same slot, with up to two retries. The slot has a 15-minute timeout. The runner records the candidate before pushing and then deploys it from a clean checkout of the confirmed remote SHA. The next session can rebase and verify while that deployment runs. If a fresh remote read cannot settle an uncertain push, the runner checks the remote before deploying and pauses new publications until restart.

Install Chrome Headless Shell for your platform from [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/) and run `--configure-browser` once per runner account. The path is saved in `$XDG_CONFIG_HOME/orumai-task-runner/config.json` or `~/.config/orumai-task-runner/config.json`. The runner can also find `chrome-headless-shell` on `PATH`, and `ORUMAI_CHROME_HEADLESS_SHELL` overrides the saved path for one launch.

The Codex sandbox allows writes to the runner account's Bun package cache, resolved with `bun pm cache`. Runner commands can reach localhost, the npm registry at `registry.npmjs.org`, and Node.js downloads at `nodejs.org`. Agents can use `bun add` and leave the updated manifest and lockfile for the runner's frozen-lockfile check.

### On-demand local previews

From a trusted checkout with dependencies installed, run

```sh
oru runner preview orumai=.
```

From the Orumai repository root, `bun run tasks:runner preview orumai=.`
also works without the global CLI.

Open [orumai.localhost:18374](http://orumai.localhost:18374/app/tasks) in Chrome.
The first visit starts the checkout's `orumai:session` in the runner's Codex
sandbox. Slow navigations show a waiting page that reloads the requested
URL when the server is ready. Other tabs share the same server, including
uncommitted edits and WebSocket updates. The proxy listens on 127.0.0.1
and requires no Orumai runner login, DNS setup or tunnel.

Register multiple checkouts by giving each one a distinct lowercase DNS label.
For example, with two prepared projects, run

```sh
oru runner preview orumai=. pigment=../pigment --port 18080 --idle-seconds 60
```

#### Preview a Git revision

Register the repository root once, then open a URL in your browser.
Replace the example branch or commit with one in your project.

| URL | Source |
| --- | --- |
| `http://orumai.localhost:18374/app/tasks` | Current working directory, including edits |
| `http://orumai--main.localhost:18374/app/tasks` | Committed tip of the local main branch |
| `http://orumai--a6ada76.localhost:18374/` | A local commit by unique prefix or full SHA |
| `http://orumai.localhost:18374/app/tasks?oru-branch=feature/Sidebar` | Exact branch name, including case and slashes |
| `http://orumai.localhost:18374/?oru-origin=main` | Current branch tip fetched directly from origin |
| `http://orumai.localhost:18374/?oru-commit=a6ada76` | Explicit local commit selector |

The hostname form accepts lowercase DNS labels up to 63 characters
including the project and separator. A suffix of 7–40 hexadecimal digits
selects a commit. Use `oru-branch` for a branch with a commit-like name.
Branch lookup tries the local branch, then the locally cached
`origin/<branch>`. Only `oru-origin` contacts the configured Git remote.
It accepts a branch name or a full 40-digit commit SHA available from that
remote. Git credentials must work without prompting. Query selectors
redirect to a dedicated hostname, preserving the path and other query
parameters. Bookmark the original selector URL to reuse it after a proxy restart.

The runner creates a temporary detached checkout for each Git preview,
runs the revision's optional `orumai:setup` and starts `orumai:session`.
Both scripts run in the runner sandbox. Only open revisions you trust,
and use seeded data. The session must report a loopback HTTP origin
with a port in `env.ORUMAI_SESSION_URL` using the ready message below.
Reload a branch URL to pick up new commits. When the tip changes, the
runner replaces that preview and disconnects its existing clients.
Commit URLs remain pinned. Check the runner output or the
`X-Oru-Commit` response header for the exact SHA.

After 15 minutes without an active request or WebSocket, the runner stops
that preview's process group and removes its temporary checkout. The next
request starts it again. Ctrl+C stops all sessions and removes the logs.
For startup errors, check `setup.log` or `session.log` in the preview
hostname's directory under the log path printed at startup, then reload to retry.

#### Authenticated tunnel previews

The dedicated Tunnel for `*.oru.run` forwards to a separate loopback proxy
on port 18375. Cloudflare Access checks the visitor's identity. Both
`cloudflared` and the proxy require a signed assertion for this application's
audience. The proxy checks it before resolving Git refs or starting a session,
then strips Access credentials before forwarding HTTP and WebSocket requests.
Keep the local-only proxy on a different port.

Use [orumai.oru.run](https://orumai.oru.run/app/tasks) for the working tree
and [orumai--main.oru.run](https://orumai--main.oru.run/app/tasks) for local
main. The same branch, commit and origin selectors work over HTTPS.
Each preview keeps its own application login. The Mac must be online and
the runner account logged in. Access to these links lets a reviewer start
code from the registered repository, so limit the policy to trusted people.

For Orumai, set `"orumaiFixtureLogin": "orumai"` in the gateway's private
`access.json` to opt the `orumai=.` registration into automatic sign-in.
Omit the setting to disable it. Every authorized visitor gets a separate
browser session for the same development owner account in that preview.
Only enable it on isolated development workspaces.

On a visit to `/`, `/app` or a workspace deep link the gateway checks the
existing session with `/api/me`. For a missing or expired session it calls
the local `/api/auth/signIn` endpoint and returns the host-only session
cookie with the page. Live runs advertise the session's `browser.fixtureLogin`
flag through their private runner record. Restart an older task runner between
jobs to pick up this support. Saved revisions use their own session declaration.
For older project chats without the flag the gateway recognizes only the
disposable checkout's private `.alchemy/runner.env` fixture. If login fails
the ordinary sign-in form remains available.

Signing out pauses automatic login for that host for the browser session.
Use `/app?oru-login=manual` to pause it before testing sign-in, or
`/app?oru-login=auto` to resume. Switching modes preserves existing app
sessions and removes the control parameter from the URL.

On the runner Mac, the `run.oru.preview` and `run.oru.tunnel` user LaunchAgents
start at login and restart on exit. Their plists live in `~/Library/LaunchAgents`.
The private directory `~/.oru/runner-preview` holds the installed CLI,
`access.json` (domain, team and Access application audience `aud`),
the tunnel credential `tunnel.token`, and `preview.log` and `tunnel.log`.
Keep the token out of the checkout and shell arguments. To inspect the services
or stop public traffic until the next login, use

```sh
launchctl print "gui/$(id -u)/run.oru.preview"
launchctl print "gui/$(id -u)/run.oru.tunnel"
launchctl bootout "gui/$(id -u)/run.oru.tunnel"
```

Resume the connector with `launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/run.oru.tunnel.plist"`.
The proxy runs a compiled copy so checkout changes do not replace the running
gateway. After verifying CLI changes, install a new build from the repo root
and restart the proxy when existing previews can be interrupted.

```sh
bun --no-env-file run --filter @orumai/cli build
install -m 700 apps/cli/dist/oru "$HOME/.oru/runner-preview/oru.new"
mv "$HOME/.oru/runner-preview/oru.new" "$HOME/.oru/runner-preview/oru"
launchctl kill SIGTERM "gui/$(id -u)/run.oru.preview"
```

#### One URL per task run

For repositories with an `orumai:session` HTTP server, add a `repositories`
mapping to the existing `~/.oru/runner-preview/access.json`. For example,
`"repositories": {"dpeek/orumai": "orumai"}` connects that GitHub repository
to the proxy's `orumai=.` registration. Use a unique lowercase project name
of at most 28 characters. Run the gateway and task runner as the same user.
Only the Access-protected gateway serves these URLs.

Each task attempt gets `https://orumai--r<run-id-without-hyphens>.oru.run/`.
The runner gives the agent this URL in `ORUMAI_PREVIEW_URL` and the prompt.
Use `ORUMAI_SESSION_URL` for local browser checks. To show a specific page
under **Latest run → Preview**, put its full preview URL on the last line of
the publish summary. Omit credentials and transient fixture identifiers.
The runner includes the root URL when no deep link is supplied.

- During implementation the URL connects to the running session, including
  uncommitted edits and hot reloads. Reviewers share its local fixture state.
- When the session ends, the same URL starts a fresh environment on demand
  from the published commit. If the runner publishes a deployment repair
  during that run, the URL follows the repair. A new task attempt gets a new URL.
- On a clean stop before publication, the runner saves tracked changes when
  possible. Untracked files are excluded. An abrupt exit falls back to the
  latest candidate submitted for verification or the initial checkout.

The runner retains Git objects and run records under
`~/.oru/runner-preview/runs` independently of disposable checkouts. Deleting
that directory breaks saved links. Only the source revision persists across
cold starts. Database contents and browser sessions can change.

#### Editing in project chat

Ask Oru to change the project, then open the preview link in its reply.
For Orumai, keep [orumai--chat.oru.run](https://orumai--chat.oru.run/) open
while you iterate. Each saved edit reaches the running dev server through
its file watcher. An idle preview starts from the latest saved draft.
Dependency manifest or lockfile changes require a fresh setup. Reload if
the browser does not reconnect. Use `?oru-branch=chat` to visit a Git
branch literally named `chat`.

The displayed commit is the draft's base. Chat can read, search, create,
edit and delete files and review the diff. Edits use exact text matches
and support UTF-8 files up to 256,000 bytes. The runner records each edit
on the local `orumai-chat` branch in that session's private checkout.
It does not push changes or modify your working tree.

On the first command or browser check in a turn, the runner prepares a
disposable copy of the saved draft. Chat can run sandboxed commands and
tests, interact with the project's managed browsers and inspect screenshots.
Use the repository tools for lasting edits. The test copy follows saved
edits and the runner closes its browsers and removes the copy when the
turn ends. The draft's `orumai:session` script determines which browsers
are available. Older Orumai drafts may only have a single owner browser.

Use `ORUMAI_SESSION_URL` for local checks. Registered projects also get
`ORUMAI_PREVIEW_URL` in the chat prompt and command environment for links
to share. This authenticated preview runs in its own sandboxed checkout
of the same draft, with separate application data and browser state.

**Stop** preserves edits already saved. **Refresh repository** starts a new
draft at the current base branch and moves the preview to it. Older checkouts
remain under `$XDG_STATE_HOME/orumai-task-runner/project-chat/<project-id>/<session-id>/repository`
(default state directory `~/.local/state`). When chat tools change, the next
message keeps the same draft and carries over up to 32,000 characters of
recent conversation text. Attach previous screenshots again if needed.

### Project sessions

Add an optional `orumai:session` script to the project’s published base branch for services the implementation agent needs. The runner runs it in the task sandbox after `orumai:setup`, with a private writable path in `ORUMAI_SESSION_DIR`. Keep the script and its children alive during implementation, write diagnostics to stderr, and print one line of JSON to stdout when service checks pass.

```json
{
  "type": "ready",
  "version": 1,
  "env": { "ORUMAI_SESSION_URL": "http://127.0.0.1:43210" },
  "browser": {
    "engine": "chrome",
    "url": "http://127.0.0.1:43210",
    "webgpu": true
  }
}
```

The runner passes `ORUMAI_SESSION_*` exports to the agent and keeps the script’s stderr in `session.log`. Put temporary credentials in a local file and export its path. Leave `browser` out for sessions without a browser. A browser request can also include CSS `readySelector` and `errorSelector` checks. Sessions may bind their own loopback port and should keep their processes in the runner’s process group. The runner closes stdin and stops the group when the task ends, including on startup failure or cancellation.

When the runner sets `ORUMAI_NAMED_BROWSERS=1`, a project can return `browsers` in place of `browser`. Use one to four requests with unique names matching `[a-z][a-z0-9_]{0,31}`. The first is the default. Keep the single `browser` response for older runners and previews.

```json
{
  "type": "ready",
  "version": 1,
  "env": { "ORUMAI_SESSION_URL": "http://127.0.0.1:43210" },
  "browsers": [
    { "name": "owner", "engine": "headless-shell", "url": "http://127.0.0.1:43210" },
    { "name": "member", "engine": "headless-shell", "url": "http://127.0.0.1:43210" }
  ]
}
```

The runner starts a separate Agent Browser session on the host for each browser request. The agent uses `"$ORUMAI_BROWSER"` through a private command socket for page inspection, interactions, and screenshots. The runner closes the browser. Use `skills list` and `skills get core` to read the command guide.

Orumai's runner stage provisions three separate logins. The owner is the default. The member and outsider start as regular users with private workspaces and no memberships. Invite the member during the test. Use the outsider to check that unrelated accounts cannot see shared data. The runner signs each browser in using Orumai's local `fixtureLogin` settings. Credentials stay out of the readiness message. The existing `ORUMAI_SESSION_ENV_FILE` contains the owner's local sign-in settings.

```sh
oru browser guide
oru browser snapshot -i
oru browser --session member snapshot -i
oru browser --session outsider snapshot -i
```

Each session also has a command such as `"$ORUMAI_SESSION_BROWSER_MEMBER"`. Cookies, storage and element refs are isolated. All browsers share the same application server and close together on completion, cancellation or startup failure.

Orumai requests Chrome Headless Shell. Pigment requests full Chrome with WebGPU and checks that the editor canvas renders. Set `ORUMAI_CHROME` on the runner host to choose a full Chrome executable.

Run logs live under `$XDG_STATE_HOME/orumai-task-runner` or `~/.local/state/orumai-task-runner`. `run.jsonl` records the push SHA and deployment result. `deploy.log` records the release build and Alchemy output. The runner completes the task through MCP after Alchemy succeeds and the public health endpoint serves the expected SHA and Worker version, provided the task still has the claimed revision. Pending releases survive restarts. If the runner was interrupted during an Alchemy apply, it reports the live SHA when available and leaves the task open for investigation. Use `oru runner --deploy-main` to reconcile and retry the latest main commit after pending automatic releases finish. Failed implementation runs retain their checkout. To retry implementation, review the log and move the task back to **Not started**.

If an Orumai production deployment fails, the runner resumes the original Codex session once with a diagnostic. The task remains in deployment and keeps its checkout during recovery. The repair can publish ahead of other candidates after verification. Other agents can keep implementing, rebasing and verifying while their pushes wait. A retry of the same SHA is available for eligible failures before Alchemy applies changes. Orumai's deploy script also retries once automatically when Cloudflare rejects a Worker upload for exceeding the startup CPU limit, Alchemy reports a Worker-only update with no migrations or successful changes, and both the production version and remote main still match their pre-upload values. If the outcome of an apply is uncertain, the resumed session can diagnose the issue for manual reconciliation. If recovery is interrupted, the journal still tracks a repair push that was already prepared. The runner records the outcome in Activity and keeps the checkout when recovery fails.
