# People and Companies migration rehearsal

Use `scripts/audit-soup.ts --contacts` on a consistent local SQLite copy at
the current migration level. The report includes a pseudonym for each
directory owner and their mapped workspace. It counts People and Companies
separately. The source fingerprints also cover account profiles, aliases,
ordered domain positions, photo references, and stored Undo snapshots.
Relationships to account identities stay in the account directory.

| Report field | Interpretation |
| --- | --- |
| `records` | People or Companies with a directory owner and no identity account. An account profile and its aliases are retained account data. |
| `legacyIds` and `legacyUndoIds` | IDs outside Soup's UUID v4 contract. Keep those records or receipts in the original directory with their IDs intact. `outsidePersonId` counts live IDs outside the current Contacts API contract. |
| `missingNames` and `missingHistoricalTimestamps` | Blank names and unavailable source history. The directory stores neither creation nor update time. A revision, SQLite row order or receipt expiry cannot recover that history. |
| `undoReceipts` | All stored Undo snapshots, including expired receipts awaiting cleanup. Preserve receipt ownership, expiry and exact snapshot values. |
| `issues` | Integrity failures. Missing or conflicting mappings, a mismatch between the workspace owner and the directory owner, memberships or foreign grants, missing owner grants, and occupied item keys block migration. Occupied keys include item tombstones and IDs reserved by Undo. The same item ID in an unrelated workspace is allowed. |
| `photoInventory` | With a restored manifest, counts and a keyed fingerprint of the referenced objects by key, size and checksum. The audit checks live photos and photos still needed for Undo at the manifest's capture time. Offline restore verifies the bytes. A `null` inventory means the audit checked only database references and key reuse. |

Only counts and keyed fingerprints leave the audit process. Use the same private
32-byte key throughout a rehearsal and keep the database, object bodies,
manifest and key private. Exit 0 means the checks passed and any requested
comparison matched. Exit 1 means an integrity issue or a comparison mismatch.
Exit 2 means the input, schema, key or baseline could not be read or compared.
Stop on a failed preflight and inspect the disposable copy. The audit opens
SQLite read-only and reports all checks from one transaction.

## Create, audit and restore the fixture

Use `sqlite3` and `age` with the populated workspace fixture. Its Contacts
mode uses the owner and two active regular accounts, two independent contacts
for the same email, a company whose domain order differs from alphabetical
order, a profile with aliases, a nameless contact, a stored Undo snapshot, an
unrelated workspace and a legacy ID. Three fixture photo objects accompany
the directory, profile and Undo references.

```sh
umask 077
rehearsal=$(mktemp -d)
age-keygen -o "$rehearsal/identity"
bun --no-env-file scripts/fixtures/soup-workspaces.ts --contacts "$rehearsal/fixture" \
  "$(age-keygen -y "$rehearsal/identity")"
bun --no-env-file scripts/backup.ts restore --snapshot "$rehearsal/fixture/archive" \
  --identity "$rehearsal/identity" --out "$rehearsal/restored"

contacts_audit() {
  bun --no-env-file scripts/audit-soup.ts --contacts "$1" \
    --key-file "$rehearsal/fixture/audit.key" \
    --photo-manifest "$rehearsal/restored/manifest.json" "${@:2}"
}
contacts_audit "$rehearsal/fixture/database.sqlite" > "$rehearsal/preflight.json"
contacts_audit "$rehearsal/restored/database.sqlite" \
  --compare "$rehearsal/preflight.json" > "$rehearsal/restored.json"
bun run test scripts/audit-contacts.test.ts apps/web/src/server/contacts.test.ts
```

Expect a matching restored report and three required photo objects. The tests
exercise the read-only CLI and directory APIs and break mappings, grants, item
keys, child references and photo coverage on disposable data. They also change
stored domain order while leaving counts equal. Keep the immutable preflight
copy and archive until the rehearsal is complete.

## Compare a future backfill and rollback

1. Use an isolated copy of the restored database and photo objects for backfill.
   Stop local writers and cleanup while taking comparison points. Apply the
   proposed migration to that copy and keep the preflight archive intact.
2. Run the audit against the expanded database. Compare `owners`, `source` and
   `photoInventory` with `preflight.json` at the same write boundary. This audit's
   collision checks are for **preflight**. Occupied keys will be expected once
   Contacts projections exist. A separate backfill check must verify what
   occupies each key. Reconcile one summary per eligible live record, no
   summaries for profiles, Undo snapshots or legacy IDs, and no Contacts items
   in unrelated workspaces. Check kind, workspace, source ID, change key,
   deletion state and retained detail values including domain order. Document
   the timestamp rule separately from source parity.
3. Open a fresh disposable copy of the expanded database with the previous
   Worker and the corresponding local photo objects. With local writers idle,
   compare source fingerprints before making changes. Then exercise private
   reads and writes, duplicate email lookup across accounts, profile aliases,
   company domain order and owner-only Undo. Re-audit after the writes and
   reconcile the intentional changes. Keep this copy separate from the
   immutable baseline.
4. Restore the original archive to a fresh local directory, and run `--compare`
   against `preflight.json` with the same key and restored manifest. Expect an
   exact match. Remove the disposable directories when finished.
