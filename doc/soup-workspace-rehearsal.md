# Workspace Soup migration rehearsal

The read-only audit runs on a consistent SQLite snapshot. Before the Soup migration it projects the move from the account tables and expects `workspace_items` to be empty. After the migration it compares the six workspace-owned tables with the sources and checks that converted workspaces inherited zero rows.

The current Worker reads the workspace item feed and search index. Initial workspace writes still enter through the account tables so previous Workers, detail tables, and existing foreign keys can use the same path. The compatibility triggers resolve the destination through `account_initial_workspaces` and copy each row or change key within the write transaction. The published version is copied unchanged. Workspaces outside the mapping have their own item, tag, relationship, and change keys. Their collections are available to owners and to accepted members with item access.

## Inventory and boundaries

`account_initial_workspaces` is the authoritative mapping. Every account, including the instance owner and disabled accounts, needs exactly one distinct existing workspace it owns. Initial workspaces must have no roster entries. Unredeemed account invitations create no account or mapping. Pending team invitations stay in the existing roster. Every team outside the mapping inherits zero rows, even when its owner also has private Soup.

| Records | Keys, dependencies and write paths to preserve |
| --- | --- |
| Items and changes | The compatibility tables use account and item IDs. `workspace_items` and `workspace_item_changes` use workspace IDs. The change index keeps the latest version of each item, tag, Related pair or dependency key. Absent endpoints in historical keys are valid tombstones. |
| Saved views | `saved_views` owns the definition and deletion receipt. A hidden view keeps its item, receipt and links and may never have published a key. Older snapshots also contain the `task_views` mirror and its two-way triggers. Preserve filter IDs as stored. A saved filter may intentionally refer to a removed item or tag. |
| Tags and links | `tags`, `item_tags` and `links` keep their IDs, names and memberships. Item mirror and identity triggers maintain UUID projections. Keep non-UUID rows and historical tag keys even when the feed omits them. |
| Relationships | `item_relations` stores ordered undirected pairs. `item_edges` stores directed task dependencies. Both endpoints use the same scope. The dependency insert trigger checks types and prevents cycles. Insert and delete triggers publish durable pair keys. |
| Tasks and projects | `tasks` belongs to an item and its optional `task_projects` reference must be in the same scope. Keep `task_runs`, their claim and assignment revisions, leases and outcomes, and both legacy version fields in `task_changes`. Project chat sessions, turns and images inherit their scope through the project. Image metadata also references `file_objects`. Project mirror and task detail, revision and run triggers still feed the item index. |
| Files and attachments | Keep `files`, `file_changes`, and every `file_objects` row, including reservations and expired cleanup entries. The uploaded key is account/item. Authored documents use their stored `document_key`. Document and project chat images use their registered keys. Task attachments use the existing account/task path and `object_id` when present, or the attachment ID for legacy uploads. Drafts may precede their tasks. `task_screenshot_cleanup` queues the physical key in `deleted_task_attachments` when a task is deleted. Those rows and expired file objects can outlive their parent items. |
| Retained account and mailbox data | `account_object_writes` and `account_deletion_objects` hold file leases and cleanup work, including accounts with an existing `account_deletions` manifest after account removal. Keep them under their original account and keys. The `mail-conversation` rows in `items` and `mail_conversations` retain mailbox ownership and access rules. Legacy tag or Related associations to mail also stay under their original account. Roster and invitation rows remain account or workspace administration data. |

Review the D1 migrations and the SQLite schema for the tables in the audit before changing ownership. In addition to the feed triggers above, preserve `file_objects_account_required`, `task_attachment_drafts_account_required`, `task_views_account_required`, the account invitation claim trigger, workspace provisioning and initial membership protection, and the account-deletion guard. The report fingerprints in-scope table, index and trigger definitions and flags newly discovered foreign-key dependents of the core storage tables.

## Preflight

1. Verify the current base with `oru verify`. Record the deployed Git SHA and Worker version. The release runner verifies the commit and runs the signed D1 item-feed probe after deployment. The probe checks a cold owner feed. Run the workspace audit as well to cover every account and the rows outside the feed.
2. Obtain a consistent SQLite copy by restoring an approved encrypted D1 and R2 backup to a fresh private directory. Use a restored database at the current migration level. Review captured object counts and checksum results. Before an ownership cutover, pause or isolate writers, uploads and cleanup while obtaining the comparison point. A running system can legitimately change receipts, leases, counters and objects between captures.
3. Create a private 32-byte random key and keep it for all comparisons in this rehearsal. Run the audit below and save its JSON as the baseline. Exit 0 means the plan reconciles. Exit 1 reports counted integrity problems or a comparison mismatch. Exit 2 means the snapshot, key, schema or baseline could not be read or compared. Stop on any failure and inspect the private copy. Investigate the ownership using source evidence before retrying. The audit does not repair records.
4. Run the existing `audit-soup.ts <snapshot>` feed audit as a separate check. Record any pre-existing unsupported legacy IDs and counter findings before assessing changes. The workspace check fingerprints legacy rows without requiring them to be visible in the feed.
5. Review cross-scope ownership and all per-table source and projected counts and fingerprints. Empty and disabled accounts still appear. Historical keys, pending records and cleanup rows participate in the comparison. Compare immutable copies with the same key and report version. To detect an association replaced with a different empty workspace owned by the same account, compare with the known-good baseline. The current schema's association table supplies the initial-workspace designation.

```sh
umask 077
openssl rand -out "$private_dir/audit.key" 32
bun --no-env-file scripts/audit-soup.ts --workspaces "$private_dir/database.sqlite" \
  --key-file "$private_dir/audit.key" > "$private_dir/baseline.json"
```

The report contains keyed SHA-256 fingerprints, counts and pseudonymous account and workspace identifiers. Each table fingerprint covers stored values in a deterministic order. The ownership column is represented by the audited source and destination scope. Object references still use their exact stored or derived keys. No record values, account IDs, emails, receipts, claim tokens or object paths are printed. SQLite checks metadata and references. The offline backup restore checks the object bytes and the presence of live referenced objects.

## Local backup and restore

Use this synthetic fixture for subsequent Soup storage changes. It seeds the old account-owned records and teams before applying the workspace migration. It includes a shared task ID with different content in two accounts, both types of pending invitation, legacy IDs, a hidden view and links, a deleted task and its cleanup, a project and a run, authored and uploaded files, and direct and queued object references.

With `sqlite3` and `age` installed, create an isolated directory and a disposable local archive identity. Use a new directory each time.

```sh
umask 077
rehearsal=$(mktemp -d)
age-keygen -o "$rehearsal/identity"
bun --no-env-file scripts/fixtures/soup-workspaces.ts "$rehearsal/fixture" \
  "$(age-keygen -y "$rehearsal/identity")"
bun --no-env-file scripts/audit-soup.ts --workspaces "$rehearsal/fixture/database.sqlite" \
  --key-file "$rehearsal/fixture/audit.key" > "$rehearsal/baseline.json"
bun --no-env-file scripts/backup.ts restore --snapshot "$rehearsal/fixture/archive" \
  --identity "$rehearsal/identity" --out "$rehearsal/restored"
bun --no-env-file scripts/audit-soup.ts --workspaces "$rehearsal/restored/database.sqlite" \
  --key-file "$rehearsal/fixture/audit.key" --compare "$rehearsal/baseline.json"
bun run test scripts/audit-soup-workspaces.test.ts apps/web/src/server/workspace-migration.test.ts
```

Expect nine verified fixture objects and a matching report. The fixture deliberately stops before the Soup migration. Run `bun run test apps/web/src/server/workspace-soup-migration.test.ts` to compare logical fingerprints, legacy feed audit counts, change versions and SQLite foreign keys across the upgrade. That test also sends previous-Worker writes through the migrated schema and exercises workspace isolation on a fresh database. For a restored snapshot comparison across schema versions, compare the logical sections and record each schema fingerprint separately. The `--compare` flag checks the entire report, including the schema fingerprint. The tests break one mapping and change a dependency to point at an item that exists only in another account. Both faults must appear. The tests also exercise the release feed with the duplicate item ID and detect a content change that leaves counts unchanged. Keep the fixture generator and tests in the normal verification suite. Remove the local rehearsal directory after use.

Use the offline restore for parity checks. The development snapshot importer intentionally rewrites and omits some rows, so it cannot serve as the parity baseline. Keep restored databases, manifests, object bodies, and the audit key private.

## Verify the combined Soup audit

With `sqlite3` installed, run `bun run test scripts/audit-soup.test.ts` on a local
checkout. The test runs the production statement against populated fixtures with
SQLite's expression-depth limit set to 100 and compares it with offline counts
for healthy and deliberately inconsistent records.

From an authorized production checkout, run the read-only D1 check with the
existing production environment. It returns one aggregate report from one
database snapshot.

```sh
bun --no-env-file --env-file=.env.production scripts/audit-soup.ts --production
```

Record a live check's time, exit code and aggregate report separately from the
local test result. Exit 0 means all counts passed, 1 reports integrity gaps, and
2 means the audit could not obtain valid counts. Tasks and Files checks validate
the live `version` counters alongside the source rows, item projections and
publication keys.

Workspace audit report version 5 uses only `account_id` and `version` for Tasks
and Files counter fingerprints. The schema fingerprint still covers their table
definitions. Regenerate an older baseline from its original snapshot with the
same key before comparing.

## Rollout and rollback

Shared item access requires an active account, an accepted membership and a separate item grant. Settings asks the owner to confirm before granting access to existing workspace content. Recipients review the warning when accepting an invitation that includes item access. Owners can cancel a pending invitation without affecting an accepted membership. Direct adds apply the owner’s grant immediately. Existing roster entries keep their access level until the owner confirms an add. When a member leaves or is removed, the grant is deleted with the roster entry. Rejoining with content access requires a new grant and a fresh replay.

The initial workspace retains its private account storage, Contacts, capture defaults and runner integration. Setting up a shared area creates an empty workspace with its own item source and roster. The `initial_workspace_sharing` table records the link without copying data or modifying the initial mapping. Keep the table and its ownership trigger when rolling back the Worker. The previous Worker can still serve the shared area through its regular workspace routes.

To pause access to initial workspace shared areas during a rollback, stop serving the setup route by rolling back the Worker, then revoke their non-owner grants. Preserve the roster and shared data so each grant can be restored with a new consent.

```sql
DELETE FROM workspace_item_readers
WHERE workspace_id IN (SELECT shared_workspace_id FROM initial_workspace_sharing)
  AND NOT EXISTS (
    SELECT 1 FROM teams
    WHERE teams.id = workspace_item_readers.workspace_id
      AND teams.owner_id = workspace_item_readers.account_id
  );
```

To pause shared access during a rollback, stop new grants by reverting the membership routes through the release runner. Remove the non-owner grants in one transaction. This preserves roster entries, workspace ownership, items, and object keys. Existing member sessions recheck access and discard the revoked workspace cache. Owners can continue to read their workspaces. Preserve the additive `can_edit` column while either Worker version may be serving requests.

```sql
DELETE FROM workspace_item_readers
WHERE NOT EXISTS (
  SELECT 1 FROM teams
  WHERE teams.id = workspace_item_readers.workspace_id
    AND teams.owner_id = workspace_item_readers.account_id
);
```

After revoking grants, rerun the read-only health probe and confirm owners can still list and download workspace content. Confirm a former member receives a denial even when replaying an old cursor or download URL. To restore access after reviewing the rollout, the owner can confirm an add in Settings for each existing member or confirm an invitation again for a pending member.

An offline device cannot receive a revocation or immediately erase its on-disk cache. Orumai hides shared items when access cannot be confirmed and only restores them after checking the current grant. On restart, it checks the grant before opening a shared cache. The next successful check removes any revoked workspace cache. Files already downloaded or copied outside the app remain on the device.

1. Release the read-only audit on its own. Verify Worker health, the signed item-feed probe and the snapshot audit. The account tables and R2 keys continue to serve both the current and previous Workers.
2. In a later storage release, expand the schema first and keep the account tables, triggers and object metadata usable by the previous Worker. Rehearse the copy on a restored local database and record per-workspace counts, fingerprints, versions and tombstones before switching reads. Use the workspace audit to compare the actual destination tables. Confirm that initial workspaces reconcile, converted teams still start empty, and mailbox and cleanup state remains under its current scope.
3. Before switching writes, prove that a rollback Worker can read and write every change made during the overlap. In an isolated rehearsal, stop the new Worker, run the previous known-good Worker against the expanded database and the same local buckets, and exercise reads and reversible writes as the owner and regular account. Check saved view undo, a linked item, an attachment download, and cursor advancement. The existing workspace migration test exercises previous-Worker roster and account statements against the migrated schema. Capture rollback writes in a separate copy from the immutable parity baseline.
4. Switch reads and writes only after parity passes. Verify both accounts that share an item ID, team isolation, pending invitations, a hidden view undo, linked items, task runs, attachment downloads and queued cleanup. Check signed feed health, source and destination fingerprints, the foreign-key graph and stored object checksums. Compare copies taken at the same write boundary.
5. If preflight or postflight fails, stop the cutover. Reverting to the prior Worker is safe for this audit-only release. For a later storage change, a Worker-only rollback requires proven compatibility and every accepted write still reachable through the old schema. Keep the old tables, triggers and object keys through that rollback window. Rehearse recovery offline first if any writes exist only in the new storage. Production recovery and releases remain under the release runner and approved operations workflow.

## Task view mirror retirement rehearsal

The [active migration](../apps/web/drizzle/20261225020753_retire_task_view_mirror/migration.sql) removes the mirror and all eight triggers. The following inventory and rollback drills describe the historical schema before that migration. The SQLite and Worker drills establish backup and rollback behavior on synthetic fixtures. The direct-SQL and legacy Tasks Worker baselines come from `a7371eb`, the parent of the change that introduced `saved_views`. The Soup-capable candidate passed the local rehearsal with the mirror and triggers in place. The production cutover requires separate owner approval and the operator checks below.

| Dependency | What to check before retirement |
| --- | --- |
| Worker readers and writers | A pre-Soup Worker lists, creates, renames, saves, hides and restores via `task_views`. Its account deletion path explicitly deletes mirror rows. The current Worker reads Tasks via `items` and `saved_views`, including the `/api/task-views` compatibility route. Writes through that route, `/api/views/tasks` and `/api/views` still invoke mirror triggers. Current account deletion reaches the mirror through cleanup of view items and saved views. Check installed versions by deployed artifact and SQL usage. The HTTP route name alone cannot identify a mirror client. |
| Triggers and keys | The saved views migration at `apps/web/drizzle/20261212122337_saved_views/migration.sql` defines `legacy_task_views_{insert,update,delete}`, `saved_views_legacy_{insert,update,delete}`, and `view_items_legacy_title`. The account deletion migration adds `task_views_account_required`. The mirror has a composite account/ID primary key and an insert-time account guard. There is no declared foreign key on the mirror or from canonical storage to it in this schema. `saved_views` references `items` by account/ID with ON DELETE CASCADE. The audit flags newly inventoried foreign-key dependents of either table. |
| Visibility, keys and related records | Legacy writes rotate current revisions and publish item and Related keys through the canonical triggers. A task view hidden by a receipt has a retained item and can retain Related pairs. A migrated hidden row may have no item key at all. Hard-deleted views can leave feed tombstones. Compare account and initial-workspace change keys and their versions, including retained Related keys, and test replay from an existing cursor. Keep filter IDs as stored, including references to removed records. Files and Search, personal and shared workspace views, tags and link records have their own storage or projection paths. |
| Backup and audit consumers | The encrypted backup carries the complete D1 SQL, including the mirror table and triggers, and captures the configured buckets separately. The offline restore checks SQL and object digests, SQLite integrity, foreign keys and required object references. It does not reconcile mirror rows. The fixture simulates the archive format with a SQLite dump. The production capture uses a D1 export with a bookmark and a separate R2 capture, so verify the capture window and reference checks. The Soup count and workspace audits validate canonical rows on both schemas and check mirror parity when the mirror is present. The fixture seeder still creates the original schema before the isolated retirement step. The development importer rewrites data and cannot prove parity. |

### Reproduce the local drill

With Bun, `sqlite3`, `age` and `age-keygen` available, run:

```sh
bun run test apps/web/src/server/task-view-retirement.test.ts \
  apps/web/src/server/task-view-compat.test.ts \
  scripts/audit-soup.test.ts scripts/audit-soup-workspaces.test.ts
```

The retirement test skips when the archive tools are absent. Check that it ran. It creates a private temporary directory, keeps the source database and its audit report read-only as the baseline, and checks the source digest again at the end. It restores two fresh copies from the encrypted fixture archive. Each restore verifies nine FILE_UPLOADS objects and matches the same keyed report. The test removes its temporary fixture artifacts on exit.

- The compatible copy exercises a same-ID view in two accounts, legacy Create and Save, current view API reads and Update, a stale revision rejection, current Delete, reopening SQLite and rebinding the Worker, legacy receipt-guarded Undo and Rename after rollback, and current Undo of a view that had never published. It checks Files and Search views, Related tombstones and reappearance, account isolation, and cursor continuity.
- On the second copy, the fixture tool applies the [retirement migration](../apps/web/drizzle/20261225020753_retire_task_view_mirror/migration.sql) in a single SQLite transaction. The test applies the same file through Alchemy's migration registry and a D1 batch on an isolated copy, including the migration ledger insert. It forces that final insert to fail, checks that the schema and ledger are unchanged, then applies the migration successfully. It compares the two resulting schemas and checks exact equality of canonical rows and feed versions, integrity, foreign keys and audit findings. It exercises the three saved-view API paths, Files and Search views, existing Tasks routes, Delete and Undo from pre-removal account and workspace cursors, and account deletion with colliding view IDs.

To apply the same change to a writable synthetic restore produced by the offline restore command, pass its directory to the fixture tool:

```sh
bun --no-env-file scripts/fixtures/retire-task-view-mirror.ts /path/to/writable-synthetic-restore
bun --no-env-file scripts/audit-soup.ts /path/to/writable-synthetic-restore/database.sqlite
bun --no-env-file scripts/audit-soup.ts --workspaces /path/to/writable-synthetic-restore/database.sqlite --key-file /path/to/audit.key
```

The workspace audit prints a version 4 report. Compare reports within the same schema and version. Across Tasks view mirror retirement, expect the schema digest and mirror inventory to change and compare the canonical rows and publication keys at the same point in time. The audits report partial mirror removal as `mirrorSchemaGaps`. A hidden Tasks view without an item key is counted separately.

### Reproduce the legacy Tasks Worker baseline

From the repository root, run the following commands with Bun, `sqlite3`, `age` and `age-keygen` installed.

```sh
bun install --frozen-lockfile
bun --no-env-file scripts/rehearse-saved-view-rollback.ts c713f5d96364392d0350f78b6c8e74efb686e6dc
```

The optional argument selects the current Worker Git revision and defaults to `HEAD`. The checkout must have the same migrations. The historical fixture stops before mirror retirement. The command builds both revisions from Git archives and their frozen lockfiles using Alchemy’s Worker bundler. It records the source SHAs and SHA-256 identifiers for the modules loaded by workerd. The rollback build is pinned to `a7371eb7cf24958b72643dbbb38dfa2acb64c7dc`, whose authenticated Tasks endpoint reads and writes the mirror directly.

The rehearsal generates the SQLite drill’s encrypted synthetic archive, restores it with the existing integrity and object-reference checks, and keeps the restored database and keyed parity report read-only. It loads a writable copy and all nine objects into local Miniflare D1 and R2 bindings. It stops each Worker before starting the next against that same storage and uses the original current bundle for the final restart. Both builds sign in the synthetic owner and regular account. Requests use loopback, a local asset stub and disabled outbound fetches. The command records the binding names and compatibility options and removes the temporary archive, database, credentials and objects on exit.

| Check | Current build | Rollback build |
| --- | --- | --- |
| Tasks and account isolation | Create the same view ID in both accounts. Edit it as owner, reject an attempted cross-account write, delete it and replay from the existing cursor. On restart, verify the rollback rename and that the regular account's view, revision and cursor are unchanged. | List each account's views, reject stale and cross-account receipts, Undo the current build's Delete and rename the restored view. |
| Soup and Related | Verify distinct Related results, view and Related tombstones after Delete, and both reappearances by replaying the same pre-swap cursor after Undo. | Probe both accounts' cursor and Related endpoints. This pre-Soup revision returns HTTP 404. |
| Files and Search | Create and edit account-scoped Files and Search definitions and confirm each accepted edit survives the swap. | Probe both definitions through the saved-view write endpoint. This revision returns HTTP 404. |
| Restored objects | Verify all nine objects at both ends of the swap and download an attachment through the authenticated Worker. | Download the same attachment through the authenticated Worker. |

Both post-run audits must show zero mirror integrity gaps, and the mirror DDL and parity baseline must match their pre-run state. The combined Soup audit can return 1 for unrelated legacy data already present in the synthetic archive. The rehearsal checks those aggregate sections against the baseline and reports saved-view gaps separately.

For work approved through Decisions, include the aggregate result, source and bundle identifiers, migration, and any failed or unverified gate in the runner’s Publish summary. Decisions History associates that delivery evidence with the approval’s reviewed requirement wording and versions. Record a failed check with the phase that blocked it and the affected coverage. Keep account data, record contents, cookies, receipts, archive credentials and the audit key out of the summary.

### Recorded legacy Tasks Worker rehearsal

The run at 2026-12-21 12:43 UTC restored through migration `20261221120454_decision_delivery_evidence`. It used Miniflare 5.20261208.1 and workerd 1.20261208.1 with compatibility date `2026-11-01` and flag `global_fetch_strictly_public`. The two builds shared the local `DB` binding (`soup-rehearsal`) and five R2 bindings. All nine objects were in `FILE_UPLOADS`.

| Build | Source revision | Bundle SHA-256 |
| --- | --- | --- |
| Current | `c713f5d96364392d0350f78b6c8e74efb686e6dc` | `066cabfd6e57a42c66fa1ec7a9ad54485eba5e50f013b5c76956c8e2380ec4d6` |
| Rollback | `a7371eb7cf24958b72643dbbb38dfa2acb64c7dc` | `db93aa81c41116a5221ddf8a4c4375c2af191b8477ac0b8a1ec58ccb4adf3973` |

The immutable baseline, SQLite integrity, keyed parity and nine object checks passed. Undo and the rollback rename survived the swap. The resumed current build replayed both accounts’ cursors and verified the returning view and Related link. Files and Search edits survived. The audits reported five saved views, three Task mirrors, one hidden view without a publication key and zero mirror integrity gaps. Workspace audit exited 0. The combined Soup audit exited 1 with the same unrelated legacy findings as the baseline.

The pre-Soup rollback build returned HTTP 404 for Files and Search saved-view writes and for Soup cursor and Related requests from both accounts. These gates are unverified for the legacy build.

### Reproduce the Soup-capable Worker swap

Use a checkout with the same migration files as the pinned current revision and the same prerequisites as the legacy drill. Pass both full Git SHAs to build the artifacts from their frozen lockfiles.

```sh
bun install --frozen-lockfile
bun --no-env-file scripts/rehearse-saved-view-rollback.ts \
  0ab436147a4e682c112892786be2aa693e295afa \
  c713f5d96364392d0350f78b6c8e74efb686e6dc
```

The first SHA selects the current Worker and the second selects an earlier candidate. The report identifies the exact module bundles loaded by workerd. It uses a single writable restore for current, candidate and the original current bundle on restart. The separate parity database and keyed report stay read-only and are checked again at the end.

The run at 2026-12-23 00:13 UTC restored through migration `20261221131848_requirement_inspections` in Miniflare 5.20261208.1 and workerd 1.20261208.1. It used loopback, compatibility date `2026-11-01` and flag `global_fetch_strictly_public`. The local D1 binding was `DB` (`soup-rehearsal`). The local R2 bindings were `FILE_UPLOADS`, `INBOX_MESSAGES`, `SENT_MESSAGES`, `PROFILE_PHOTOS` and `VAULT_FILES`. The nine fixture objects were all in `FILE_UPLOADS`. The JSON report lists the bucket identifiers and other local bindings.

| Build | Source revision | Bundle SHA-256 |
| --- | --- | --- |
| Current and resumed | `0ab436147a4e682c112892786be2aa693e295afa` | `e49d6aaacd319503c346b952ca7161fdc632d92dfc9290738b89fd5f3fe4b14e` |
| Soup candidate | `c713f5d96364392d0350f78b6c8e74efb686e6dc` | `066cabfd6e57a42c66fa1ec7a9ad54485eba5e50f013b5c76956c8e2380ec4d6` |

| Phase | Result | Coverage |
| --- | --- | --- |
| Restore | 5 passed | Distinct artifacts, SQLite integrity, foreign keys, reference checks, nine object checksums and keyed parity on the restore and writable copy. |
| Current | 7 passed | Authenticated attachment, Tasks, Files and Search writes, colliding-ID isolation, stale revisions and receipts, Delete and both tombstones. |
| Candidate | 7 passed | Authenticated attachment, colliding-ID isolation, Tasks Undo and edit, Files and Search definition reads and edits, existing cursor advancement and Related reappearance. |
| Resumed current | 6 passed | Candidate definitions and revisions, continued replay for both accounts, authenticated Related and attachment reads, nine matching R2 checksums. |
| Final | 2 passed | Immutable parity database and report, unchanged mirror table and triggers, zero saved-view integrity gaps and unchanged unrelated legacy findings. |

All 27 synthetic gates passed. Workspace audit exited 0. Soup audit exited 1 with the same unrelated legacy findings as the baseline. After the archive verification messages, the JSON report gives each gate's phase, build and result. The two-SHA command exits nonzero if any synthetic gate fails or remains unverified, including when a required artifact, binding or route is unavailable.

Include these aggregate results and identifiers in the runner's Publish summary so the existing Decisions History delivery entry can show them alongside the reviewed requirement wording and versions. Confirm the entry through History when available. The managed local History fixture did not contain the approval, so confirmation of this run's History entry is unverified.

### Backup preflight for an isolated saved-view rollback rehearsal

1. **Trace the capture.** The [backup command](../scripts/backup.ts) resolves the source Worker's D1 and R2 bindings, records `createdAt`, downloads the complete D1 SQL export with its `at_bookmark`, checks it in SQLite and encrypts it. It then pages through each configured R2 bucket and downloads its objects. It checks each download's ETag against the listing and its byte count against the listed size, records SHA-256 for the SQL and each object, checks required references and writes the encrypted manifest with `completedAt`. See the [D1 and R2 capture code](../scripts/backup/cloudflare.ts).
2. **Verify one capture window.** Require a UTC operator record tied to the archive and source bindings. It must show when writes, uploads and cleanup were paused and drained before the D1 export began and when they resumed, after the last R2 read. Account for in-flight operations, background jobs and direct bucket writers. If the operator isolated the capture, identify the fixed copies for both stores and show that they came from the same boundary and stayed unchanged during collection. Record the D1 export and R2 collection times within that window. The manifest timestamps measure the capture run, and the D1 bookmark identifies its database snapshot. ETag, byte counts, digests and reference checks cover the collected data. Establish cross-store consistency from the operator record.
3. **Check archive eligibility.** Match the capture record to the manifest's source Worker, D1 and R2 identifiers, UTC bounds, and genuine D1 export bookmark. Confirm the latest applied migration identifier from the restored `__alchemy_migrations` ledger. Retain the SQL size and SHA-256, and reconcile each source bucket's listing count with the manifest and verified restore count, including zero counts. Retain the manifest's per-object sizes and SHA-256 checksums by binding for `INBOX_MESSAGES`, `SENT_MESSAGES`, `PROFILE_PHOTOS`, `VAULT_FILES` and `FILE_UPLOADS`. A fixture bookmark or missing capture-window evidence leaves eligibility unverified.
4. **Reuse the offline checks.** Run `backup.ts restore` as shown above into fresh private storage. It verifies SQL and object sizes and SHA-256, `PRAGMA integrity_check`, `PRAGMA foreign_key_check` and required object references. Run `audit-soup.ts <snapshot>` for mirror gaps and `audit-soup.ts --workspaces <snapshot> --key-file <private-key> --compare <baseline.json>` for keyed parity. Use the same key and report version as the immutable, known-good baseline from the same capture boundary. Confirm the mirror schema and triggers, and recheck the baseline database and report digests after the rehearsal. Keep Worker writes on a separate copy.
5. **Record the later swap inputs.** Following the [recorded Worker swap](#reproduce-the-soup-capable-worker-swap), record the full source Git SHAs and loaded bundle SHA-256s for current, rollback and resumed current, plus the restored migration, Miniflare/workerd versions and compatibility date and flags. Record the test `DB` and five R2 binding names and local resource IDs, any auxiliary binding names and stubs, loopback host and disabled outbound access.

Record the findings, fixture checks and remaining gaps through the runner's Publish summary. In Decisions History, confirm that the delivery entry appears against the approval's reviewed requirement wording and versions. Keep credentials, object keys and record contents out of the entry. The local History fixture contains no matching approval. History confirmation and the production restore gate remain unverified.

### Saved-view cutover checklist

Use this once per database that still has the mirror. Check the migration ledger before acting.

- [ ] Obtain and record explicit owner approval for the production cutover separately from approval of the staged migration and fixture results. Identify the reviewed SQL, target database and serving Worker artifact.
- [ ] Record the serving Git SHA, Worker version IDs, traffic splits, and scheduled and service-bound consumers. Confirm the serving Worker uses `items` and `saved_views` for saved-view reads and writes on all three API paths, including `/api/task-views`. Check account cleanup and confirm traffic and background invocations from mirror-dependent versions have drained.
- [ ] Pause affected writes and drain in-flight requests and background writers. Record when the pause is fully in effect, the final D1 bookmark, and the account and workspace feed versions.
- [ ] Verify an existing encrypted D1 and R2 backup covers all accepted affected writes through that boundary. Match the backup to the correct bindings and verify its capture window and bookmark against the drained write boundary. Confirm recovery staff can decrypt and restore it, and verify digests, SQLite integrity, foreign keys and object references using the [backup preflight](#backup-preflight-for-an-isolated-saved-view-rollback-rehearsal). If coverage cannot be established, keep writes paused and stop the migration.
- [ ] Capture the pre-removal audit baseline while writes are paused. Require mirror parity, and record the canonical definitions, revisions, hidden receipts, Related pairs and account and workspace feed keys and versions using the existing audits and private audit key.
- [ ] At the approved cutover, place the staged SQL in the active `apps/web/drizzle` history after the latest migration. Remove the Drizzle mirror declaration and generate the matching snapshot in the same change. Review the generated output so the reviewed SQL is the sole forward drop. Apply it through Alchemy as one D1 batch with its ledger entry.
- [ ] Before reopening writes, confirm the mirror table, indexes and all eight triggers are gone and the canonical publication triggers remain. Require passing integrity and foreign-key checks, identical canonical and feed values against the paused baseline, and no new audit findings. Run a controlled saved-view smoke test through the serving Worker while ordinary writes are paused. Exercise all three API paths, open an existing Tasks view and nested task URL, and check Delete, Undo and cursor replay with a test view.
- [ ] Keep affected writes paused if recovery is needed before reopening. Restore from the verified backup and repeat the integrity, audit and saved-view checks against the restored schema. Once writes reopen, fix forward to preserve subsequent accepted writes.

Any failed or unverified gate keeps retirement at no-go. Record UTC, artifact and migration identifiers, counts or keyed fingerprints, and pass/fail evidence. Keep credentials, row values, decrypted archives, receipts and the audit key in private storage.
