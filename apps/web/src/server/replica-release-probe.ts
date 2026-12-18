import type { D1Database } from "@cloudflare/workers-types";
import { Link } from "@orumai/core/links";
import { Schema } from "effect";
import { contactsFromItems } from "../item-contacts.ts";
import { filesFromItems } from "../item-files.ts";
import { projectsFromItems } from "../item-projects.ts";
import { replayItems } from "../item-replay.ts";
import {
  ItemPage,
  workspaceDirectoryItemsFormat,
  type ItemIndex,
} from "../item-sync-contract.ts";
import { itemTagCatalogComplete } from "../item-tag-catalog.ts";
import { tasksFromItems } from "../item-tasks.ts";
import { replicaProbeIndependent } from "../replica-release-proof.ts";
import {
  probeIndependentItemScope,
  probeItemScope,
  readProbeItemPage,
  readProbeRelationships,
  type ProbeItemScope,
} from "./item-sync.ts";
import { listPeople } from "./people-store.ts";

const allChecks = (ok: boolean) => ({
  items: ok,
  projects: ok,
  tasks: ok,
  files: ok,
  links: ok,
  tags: ok,
  contacts: ok,
  relationships: ok,
  dependencies: ok,
});
const failed = allChecks(false);
const validPage = Schema.is(ItemPage);
const validUrl = Schema.is(Link.fields.url);
const maxPages = 128;

const readIndex = async (
  db: D1Database,
  account: string,
  scope: ProbeItemScope,
  signal: AbortSignal,
) => {
  const format = workspaceDirectoryItemsFormat;
  const replay = replayItems(null, format);
  let step = replay.next();
  for (let count = 0; !step.done && count < maxPages; count++) {
    signal.throwIfAborted();
    const page = await readProbeItemPage(db, account, scope, step.value);
    if (
      typeof page === "string" ||
      !validPage(page) ||
      page.version > scope.feedVersion ||
      page.changes.some(({ kind }) => kind === "tag")
    )
      return null;
    step = replay.next({ page, format, current: true });
  }
  return step.done ? step.value : null;
};

const endpointKey = (firstId: string, secondId: string) =>
  `${firstId}:${secondId}`;

const relationshipChecks = async (
  db: D1Database,
  account: string,
  scope: ProbeItemScope,
  index: ItemIndex,
) => {
  const edges = index.edges ?? [];
  const [related, dependencies] = await readProbeRelationships(
    db,
    account,
    scope,
    index.relations.length + 1,
    edges.length + 1,
  );
  const kinds = new Map(index.items.map(({ id, kind }) => [id, kind]));
  const relationKeys = new Set(
    index.relations.map(({ firstId, secondId }) =>
      endpointKey(firstId, secondId),
    ),
  );
  const edgeKeys = new Set(
    edges.map(({ sourceId, targetId }) => endpointKey(sourceId, targetId)),
  );
  return {
    relationships:
      related!.results.length === relationKeys.size &&
      related!.results.every(
        ({ firstId, secondId, valid }) =>
          valid === 1 &&
          firstId < secondId &&
          kinds.has(firstId) &&
          kinds.has(secondId) &&
          relationKeys.has(endpointKey(firstId, secondId)),
      ),
    dependencies:
      dependencies!.results.length === edgeKeys.size &&
      dependencies!.results.every(
        ({ firstId, secondId, valid }) =>
          valid === 1 &&
          firstId !== secondId &&
          kinds.get(firstId) === "task" &&
          kinds.get(secondId) === "task" &&
          edgeKeys.has(endpointKey(firstId, secondId)),
      ),
  };
};

const contactsMatch = async (
  db: D1Database,
  account: string,
  scope: ProbeItemScope,
  index: ItemIndex,
) => {
  if (scope.initialAccount === null)
    return index.items.every(({ kind }) => kind !== "contact");
  const contacts = contactsFromItems(index);
  if (!contacts) return false;
  const directory = await listPeople(
    db,
    account,
    undefined,
    contacts.length + 1,
  );
  const people = new Map(contacts.map((person) => [person.id, person]));
  return (
    people.size === directory.length &&
    directory.every((person) => {
      const projected = people.get(person.id);
      return (
        projected?.revision === person.revision &&
        projected.name === person.name &&
        projected.kind === person.kind &&
        projected.avatarStyle === person.avatarStyle &&
        projected.iconDomain === person.iconDomain &&
        projected.photo === (person.photo ? person.revision : null) &&
        JSON.stringify(projected.addresses) ===
          JSON.stringify(person.addresses) &&
        JSON.stringify(projected.domains) === JSON.stringify(person.domains)
      );
    })
  );
};

// Exercise a cold read of the same D1 feed and projections as the browser.
// Never log or return owner data, including validation errors.
export const probeItemFeed = async (
  db: D1Database,
  account: string,
  workspaceId?: string,
  requestSignal?: AbortSignal,
) => {
  const deadline = AbortSignal.timeout(18_000);
  const signal = requestSignal
    ? AbortSignal.any([requestSignal, deadline])
    : deadline;
  try {
    signal.throwIfAborted();
    let scope =
      workspaceId === replicaProbeIndependent
        ? await probeIndependentItemScope(db, account)
        : await probeItemScope(db, account, workspaceId);
    signal.throwIfAborted();
    if (!scope) return failed;
    if (scope.workspaceId === null)
      return allChecks(workspaceId === replicaProbeIndependent);

    for (let attempt = 0; attempt < 2; attempt++) {
      const index = await readIndex(db, account, scope, signal);
      signal.throwIfAborted();
      const relationships = index
        ? await relationshipChecks(db, account, scope, index)
        : null;
      signal.throwIfAborted();
      const contacts =
        index && (await contactsMatch(db, account, scope, index));
      signal.throwIfAborted();

      // D1 resolves each page in its own snapshot. Check the unfiltered
      // publication clocks around both replay and comparison, and discard
      // every result from a moving feed. Keep the originally selected grant
      // pinned so revocation cannot turn into a successful empty discovery.
      const current = await probeItemScope(db, account, scope.workspaceId);
      signal.throwIfAborted();
      if (
        !current ||
        current.accessRevision !== scope.accessRevision ||
        current.initialAccount !== scope.initialAccount
      )
        return failed;
      if (
        current.feedVersion !== scope.feedVersion ||
        current.sourceVersion !== scope.sourceVersion
      ) {
        scope = current;
        continue;
      }
      if (!index || !relationships) return failed;
      return {
        items: true,
        projects: projectsFromItems(index) !== null,
        tasks: tasksFromItems(index) !== null,
        files: filesFromItems(index) !== null,
        links:
          index.linksComplete === true &&
          index.items.every(
            ({ kind, title, savedAt }) =>
              kind !== "link" ||
              (validUrl(title) &&
                savedAt !== undefined &&
                Number.isFinite(new Date(savedAt).getTime())),
          ),
        tags: itemTagCatalogComplete(index),
        contacts: contacts === true,
        ...relationships,
      };
    }
    return failed;
  } catch {
    return failed;
  }
};
