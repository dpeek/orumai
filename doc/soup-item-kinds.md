# Adding an item kind to Soup

Start with the smallest useful summary. An item has a workspace, a stable
UUID v4, a kind, a title, a revision and timestamps. Keep the domain record
responsible for its own validation, content and write API. A link uses
the workspace and item IDs. Two workspaces can contain the same item ID.

## Decide who can read it

Register a kind only if **every reader of its workspace may see the summary,
its ID and its relationships**. Check whether the record exists in a narrower
scope. For example, a `mail-conversation` row in `items` still requires a
mailbox grant. Keep Mail outside the catalog, publication triggers and
workspace replicas. Keep secrets, private view
definitions and object keys out of shared summaries.

Resolve creation to one writable workspace. Check the current grant and
access revision when writing, including for both endpoints of a relationship.
Use the source that selected the item when opening its detail or applying
updates. Never look up a missing ID in a different workspace.

### Resolve references on the server

[ItemReference](../apps/web/src/item-reference-contract.ts) identifies a
workspace item by workspace and item ID, or a Mail conversation by mailbox
and conversation item ID. A Mail message ID selects a message for navigation
and can change without changing the reference's identity. The existing API
routes, saved filters and selection URLs continue to use their current shapes.

Validate IDs and dispatch by source in the server resolver. The workspace
reader joins the exact reference to the signed-in actor's current readable
workspace grant and applies the item's visibility and client format checks.
Missing, inaccessible and unsupported references resolve to the same absent
result. Get titles, destinations and actions from the authorized source. A
relationship grants no access to either endpoint. Apply both endpoint checks
in the query that produces Related, dependency and picker rows, before sorting,
counting, grouping or paging. On mutation, require writable access and recheck
both endpoints and the grant revision in the write transaction.

A future source should add a resolver branch that supplies its own scoped
read and write predicates and resolves the record in that scope. Reuse the
predicates when querying relationships and again inside the mutation. For
Mail, use the mailbox's current read or management check and confirm the
conversation and selected message belong to that mailbox. Private Mail links
also require the signed-in actor to own the mailbox and the linked initial
workspace, with current read access to both. Mutations also require current
mailbox management and workspace write access. Store and query those links
outside workspace sync. The [private Mail relations store](../apps/web/src/server/private-mail-relations.ts)
checks the active session, the current workspace access revision, and both
endpoints in the same database operation. Its writer is internal for this
rollout. Call the reader again after reconnect or an account change and keep
the results out of persistent Soup caches.

Private pairs use canonical `item_relations` rows. The workspace mirror and
change triggers exclude Mail endpoints. A conversation hidden in Trash keeps
its pairs until its last retained message is purged. Saved view Undo keeps
the original item. Contact Undo keeps pairs in account-scoped storage tied to
the deletion receipt and the surviving Mail item. Permanent deletion drops
the pairs. The [workspace audit](../scripts/audit-soup-workspaces.sql) checks
private pair structure and flags public change keys that name Mail or lack
evidence of a published endpoint.

Keep the private Mail relations migration installed when rolling back the
Worker. Its database trigger moves the losing pairs during the membership
update, before the previous Worker's tag-only merge deletes losing items.
The same transaction transfers pairs held for contact Undo. Verify that the
rollback Worker still moves memberships before deleting conversation items.
Before enabling creation, rehearse a merge, final purge, and contact Undo
with the rollback build against a copy of the upgraded database. A schema
rollback past this migration requires restoring a compatible backup before
resuming Mail indexing once private pairs exist.

## Register the reader

Add a stable key to [itemCatalog](../apps/web/src/items-contract.ts).
Changing a key or search value affects stored records, URLs and saved queries.

| Field | Decision |
| --- | --- |
| `label`, `plural` | Supply both forms for detail, Search and Related. |
| `search` | Use a unique search type. Reserve `all`, `items`, `mail` and `tag-choices`. |
| `searchChoice`, `browse` | Use `searchChoice` to include the kind in Search results and the type picker. Use `browse` to allow an empty search. The tag picker uses `tag-choices` to read tags. |
| `taggable` | Enable tag membership only when both write paths support it. |
| `editor` | Use `fetch` for an editor that can load directly from an authorized initial workspace, `indexed` when it needs a local row, or `none` for a separate destination. |
| `publication` | Use `item` for title and timestamp changes, `revision` when a detail edit can leave both unchanged, or `view` for the existing saved-view definition lifecycle. |
| `coverage` | Name the local index field that signals missing data. A version of `null` or a completeness flag of `false` sends Search to the server. Use `null` for a kind with no separate signal. |

1. Add the icon and detail path in [item-detail.ts](../apps/web/src/item-detail.ts).
   Handle direct links in [workspace-route.ts](../apps/web/src/workspace-route.ts)
   and wire up the editor if needed. Reuse the detail shell and the Related
   slot. A workspace link must retain its source even when the same ID exists
   elsewhere.
2. Declare the source table and key in `workspaceProjections` in
   [server/search.ts](../apps/web/src/server/search.ts). Search checks for
   missing rows in both directions. Use `null` only when the kind has no
   workspace detail table. For instance, `saved_views` definitions currently
   resolve only through the initial workspace. Personal views stay separate.
3. If offline lists need extra fields, bound and validate the projection in
   [item-sync-contract.ts](../apps/web/src/item-sync-contract.ts) and
   [server/item-sync.ts](../apps/web/src/server/item-sync.ts). Update coverage
   checks, merging and fallback reads. A malformed detail must leave other
   records readable. Include only fields permitted for the entire source.

## Publish and backfill

Use [soup-scope.ts](../apps/web/src/server/soup-scope.ts) to choose the write
path. An initial workspace still accepts account writes and mirrors them
into workspace tables. An independent workspace writes directly to its own
tables. Use a single writer for each change to avoid publishing it twice.

1. For schema changes update [schema.ts](../apps/web/src/server/schema.ts)
   and run `bun run db:generate`. For trigger-only changes create a fresh
   migration with `bun run db:generate --custom --name <name>`. Leave applied
   migrations intact.
2. Run `bun --no-env-file scripts/soup-publication.ts` from the root. It
   applies the checkout's migrations in memory and prints SQL for missing
   kinds in the publication triggers. Review the SQL and place it in the new
   migration **before** inserting items. Keep the statement breakpoints.
   Rerun the helper and expect empty output. It refuses to remove published
   kinds or rewrite unrecognized guards.
3. Add the domain-specific writes or triggers and the backfill. The helper
   only extends existing trigger lists. Ensure child edits, same-millisecond
   edits, deletion and undo publish changes. Preserve timestamps, revisions
   and existing valid IDs. Account for legacy IDs explicitly and stop on
   same-workspace collisions. Preserve originals for recovery.
4. Check every eligible source row has the correct item and reachable change
   key, and every item resolves to the correct source. Include pre-existing
   rows and tombstones. Reconcile counts and links per workspace. Investigate
   differences before switching readers or retiring an old replica.

## Verify and release

Extend the [populated upgrade fixture](../scripts/fixtures/soup-workspaces.ts)
and cover the domain write API as well as raw publication. Test both scopes,
an unreadable workspace, revocation, duplicate IDs across workspaces, tag
changes where supported, both ends of a link, deletion and replay from an
old cursor. Compare local and server search and open a result from each.

```sh
bun run test apps/web/src/item-catalog.test.ts scripts/soup-publication.test.ts \
  apps/web/src/server/item-publication.test.ts \
  apps/web/src/server/workspace-soup-migration.test.ts \
  apps/web/src/server/workspace-search.test.ts
bun run orumai:verify
```

The item schema uses a closed set of kinds. Before publishing a new one,
stage the compatible readers and Worker first. Account and workspace readers
offer formats 7 and 8 with their sorted catalog in
`x-orumai-items-accept-format`. The Worker accepts the offer only if it has the
same catalog. Formats 5 and 6 keep the original six kinds and their respective
numeric and workspace cursors. Search, saved queries, item detail and Related
use the same catalog check. Replicas rebuild from zero when the accepted
format or catalog changes and keep the confirmed snapshot until the replay
finishes.

The item feed also offers formats 9 and 10 for the private Contacts
projection. Formats 7 and 8 still carry Contact summaries. The final page
supplies a directory count when the source, items and change keys agree.
The replica checks the assembled directory against that count. People and
Companies use the confirmed private directory when it passes that check.
Cold and incomplete replicas use the Contacts list API. Contact writes still
use the domain API and its change keys reconcile those writes with the feed.

For each item beyond the original six kinds, publication must reserve a change
key with resource `kind`, the item ID in `id`, and its kind in `second_id`.
Give the key its own version in the same source and transaction as the first
item publication. Retain it through deletion and undo so older readers can
filter both item tombstones and relationship changes after an endpoint row is
gone. The marker is internal to the feed. Do not reuse the same ID for another
kind in the same workspace. For an initial workspace, publish the key through
the account feed so the mirror keeps it alongside the existing change keys.
Once publishing additional kinds, use a Worker with this filtering when
rolling back.

Extend the [feed audit](../scripts/audit-soup.ts) and
[release probe](../apps/web/src/server/replica-release-probe.ts) for new
projections. Rehearse the [backup and restore](soup-workspace-rehearsal.md)
and verify reads and writes across a rollback. Retire superseded storage
in a separate migration once coverage and recovery have been demonstrated.

Run the [Contacts preflight](soup-contacts-rehearsal.md) before adding People
or Companies to Soup. The private directory and the account profile use
different access rules.
