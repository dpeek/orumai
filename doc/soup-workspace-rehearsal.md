# Workspace Soup migration rehearsal

The read-only audit runs on a consistent SQLite snapshot. Before the Soup migration it projects the move from the account tables and expects `workspace_items` to be empty. After the migration it compares the six workspace-owned tables with the sources and checks that converted workspaces inherited zero rows.

The current Worker reads the workspace item feed and search index. Initial workspace writes still enter through the account tables so previous Workers, detail tables, and existing foreign keys can use the same path. The compatibility triggers resolve the destination through `account_initial_workspaces` and copy each row or change key within the write transaction. The published version is copied unchanged. Workspaces outside the mapping have their own item, tag, relationship, and change keys. Their collections are available to owners and to accepted members with item access.

## Inventory and boundaries

`account_initial_workspaces` is the authoritative mapping. Every account, including the instance owner and disabled accounts, needs exactly one distinct existing workspace it owns. Initial workspaces must have no roster entries. Unredeemed account invitations create no account or mapping. Pending team invitations stay in the existing roster. Every team outside the mapping inherits zero rows, even when its owner also has private Soup.

| Records | Keys, dependencies and write paths to preserve |
| --- | --- |
| Items and changes | The compatibility tables use account and item IDs. `workspace_items` and `workspace_item_changes` use workspace IDs. The change index keeps the latest version of each item, tag, Related pair or dependency key. Absent endpoints in historical keys are valid tombstones. |
| Saved views | `saved_views` owns the definition and deletion receipt. A hidden view keeps its item, receipt and links and may never have published a key. The two-way `legacy_task_views_*` and `saved_views_legacy_*` triggers keep `task_views` writable by the preceding Worker. Preserve filter IDs as stored. A saved filter may intentionally refer to a removed item or tag. |
| Tags and links | `tags`, `item_tags`, `links` and the retired `link_changes` outbox keep their IDs, names, memberships and queued changes. Item mirror and identity triggers maintain UUID projections. Keep non-UUID rows and historical tag keys even when the feed omits them. |
| Relationships | `item_relations` stores ordered undirected pairs. `item_edges` stores directed task dependencies. Both endpoints use the same scope. The dependency insert trigger checks types and prevents cycles. Insert and delete triggers publish durable pair keys. |
| Tasks and projects | `tasks` belongs to an item and its optional `task_projects` reference must be in the same scope. Keep `task_runs`, their claim and assignment revisions, leases and outcomes, and both legacy version fields in `task_changes`. Project chat sessions, turns and images inherit their scope through the project. Image metadata also references `file_objects`. Project mirror and task detail, revision and run triggers still feed the item index. |
| Files and attachments | Keep `files`, `file_changes`, and every `file_objects` row, including reservations and expired cleanup entries. The uploaded key is account/item. Authored documents use their stored `document_key`. Document and project chat images use their registered keys. Task attachments use the existing account/task path and `object_id` when present, or the attachment ID for legacy uploads. Drafts may precede their tasks. `task_screenshot_cleanup` queues the physical key in `deleted_task_attachments` when a task is deleted. Those rows and expired file objects can outlive their parent items. |
| Retained account and mailbox data | `account_object_writes` and `account_deletion_objects` hold file leases and cleanup work, including accounts with an existing `account_deletions` manifest after account removal. Keep them under their original account and keys. The `mail-conversation` rows in `items` and `mail_conversations` retain mailbox ownership and access rules. Legacy tag or Related associations to mail also stay under their original account. Roster and invitation rows remain account or workspace administration data. |

Review the D1 migrations and the SQLite schema for the tables in the audit before changing ownership. In addition to the feed triggers above, preserve `file_objects_account_required`, `task_attachment_drafts_account_required`, `task_views_account_required`, the account invitation claim trigger, workspace provisioning and initial membership protection, and the account-deletion guard. The report fingerprints in-scope table, index and trigger definitions and flags newly discovered foreign-key dependents of the core storage tables.

## Preflight

1. Verify the current base with `oru verify`. Record the deployed Git SHA and Worker version. The release runner verifies the commit and runs the signed D1 item-feed probe after deployment. The probe checks a cold owner feed. Run the workspace audit as well to cover every account and the rows outside the feed.
2. Obtain a consistent SQLite copy by restoring an approved encrypted D1 and R2 backup to a fresh private directory. Use a restored database at the current migration level. Review captured object counts and checksum results. Before an ownership cutover, pause or isolate writers, uploads and cleanup while obtaining the comparison point. A running system can legitimately change receipts, leases, counters and objects between captures.
3. Create a private 32-byte random key and keep it for all comparisons in this rehearsal. Run the audit below and save its JSON as the baseline. Exit 0 means the plan reconciles. Exit 1 reports counted integrity problems or a comparison mismatch. Exit 2 means the snapshot, key, schema or baseline could not be read or compared. Stop on any failure and inspect the private copy. Investigate the ownership using source evidence before retrying. The audit does not repair records.
4. Run the existing `audit-soup.ts <snapshot>` feed audit as a separate check. Record any pre-existing unsupported legacy IDs and retired queue or counter findings before assessing changes. The workspace check fingerprints legacy rows without requiring them to be visible in the feed.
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
2 means the audit could not obtain valid counts. Legacy Tasks and Files counter
lag is informational unless you pass `--require-drained`.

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
