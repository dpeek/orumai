import { Effect, Option, Schema } from "effect";
import { CompanyAvatarStyle } from "./company-avatar-contract.ts";
import { isCompanyDomain, normalizeCompanyDomain } from "./company-domains.ts";
import { StoredFile } from "./files-contract.ts";
import { ItemEdge } from "./item-relations-contract.ts";
import {
  ItemId,
  itemKinds,
  ItemSummary,
  ItemTagIds,
  Tag,
  type ItemKind,
} from "./items-contract.ts";
import { SavedView } from "./saved-views-contract.ts";
import {
  ContactKind,
  PersonEmail,
  PersonId,
  companyDomainLimit,
  normalizePersonEmail,
  personAddressLimit,
  personNameLimit,
} from "./people-contract.ts";
import {
  Project,
  projectDescriptionLimit,
} from "./task-projects-contract.ts";
import { Task } from "./tasks-contract.ts";
import { WorkspaceId, workspaceIdHeader } from "./workspaces-contract.ts";

export const itemChangesApi = "/api/items/changes";
export const itemSourcesApi = "/api/items/sources";
export const filesVersionHeader = "x-orumai-files-version";
export const itemsVersionHeader = "x-orumai-items-version";
export const itemsFormatHeader = "x-orumai-items-format";
export const itemsFormat = "5";
export const workspaceItemsFormat = "6";
export const itemsAcceptFormatHeader = "x-orumai-items-accept-format";
export const catalogItemsFormat = "7";
export const workspaceCatalogItemsFormat = "8";
export const directoryItemsFormat = "9";
export const workspaceDirectoryItemsFormat = "10";
export const hasDirectoryProjection = (format: string | null | undefined) =>
  format === directoryItemsFormat || format === workspaceDirectoryItemsFormat;
const CatalogFormat = Schema.Literals([
  catalogItemsFormat,
  workspaceCatalogItemsFormat,
  directoryItemsFormat,
  workspaceDirectoryItemsFormat,
]);
export const isCatalogFormat = Schema.is(CatalogFormat);
export const isWorkspaceItemsFormat = (format: string | null | undefined) =>
  format === workspaceItemsFormat ||
  format === workspaceCatalogItemsFormat ||
  format === workspaceDirectoryItemsFormat;

const legacyItemKinds: readonly ItemKind[] = [
  "file",
  "link",
  "project",
  "tag",
  "task",
  "view",
];
export const readableItemKinds = (format?: string | null) =>
  isCatalogFormat(format) ? itemKinds : legacyItemKinds;

// A client can stay signed in across a release that grows the closed schema.
// Only opt into the catalog when the client and Worker support the same kinds.
const catalogKinds = [...itemKinds].sort().join(",");
export const itemFormatOffer = (format: typeof CatalogFormat.Type) =>
  `${format}:${catalogKinds}`;
export const itemReadFormat = (offer?: string | null) => {
  if (offer === itemFormatOffer(catalogItemsFormat)) return catalogItemsFormat;
  if (offer === itemFormatOffer(workspaceCatalogItemsFormat))
    return workspaceCatalogItemsFormat;
  if (offer === itemFormatOffer(directoryItemsFormat))
    return directoryItemsFormat;
  if (offer === itemFormatOffer(workspaceDirectoryItemsFormat))
    return workspaceDirectoryItemsFormat;
};

// Use a compatible request format with an opt-in so a rolled-back Worker
// can serve the original protocol, including its collection projections.
export const itemReadHeaders = {
  [itemsAcceptFormatHeader]: itemFormatOffer(catalogItemsFormat),
};
export const itemsCursorHeader = "x-orumai-items-cursor";
export const itemsFallbackHeader = "x-orumai-items-fallback";
export const itemsAccessChangedStatus = 412;
export const itemsAccessHeader = "x-orumai-items-access";
export const itemsAccountHeader = "x-orumai-items-account";
export const itemPageRecords = 256;
export const itemPageBytes = 192 * 1024;

const AccessRevision = Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/));
export const ItemSource = Schema.Struct({
  workspaceId: WorkspaceId,
  accessRevision: AccessRevision,
  initial: Schema.Boolean,
  writable: Schema.optionalKey(Schema.Boolean),
  owner: Schema.optionalKey(Schema.Boolean),
  name: Schema.optionalKey(Schema.String),
});
export type ItemSource = typeof ItemSource.Type;
export type ItemSourceRef = Pick<ItemSource, "workspaceId" | "accessRevision">;
export const ItemSources = Schema.Array(ItemSource);
export const ItemSourceInventory = Schema.Struct({ sources: ItemSources });
export type ItemSourceInventory = typeof ItemSourceInventory.Type;

export const itemCursor = (
  { workspaceId, accessRevision }: ItemSourceRef,
  version: number,
) => `${workspaceId}.${accessRevision}.${version}`;

const isWorkspaceId = Schema.is(WorkspaceId);
const isAccessRevision = Schema.is(AccessRevision);
export const editorHeaders = (source?: ItemSource): Record<string, string> =>
  source
    ? {
        [itemsAccessHeader]: itemCursor(source, 0),
        ...(source.initial ? {} : { [workspaceIdHeader]: source.workspaceId }),
      }
    : {};

// Scope browser media requests at render time only. Persisted Markdown uses
// stable paths, independent of the viewer and their current access revision.
export const editorMediaUrl = (url: string, source?: ItemSource) => {
  if (!source || source.initial || !/^\/api\/(?:files|tasks)\//u.test(url))
    return url;
  const params = new URLSearchParams({
    workspaceId: source.workspaceId,
    accessRevision: source.accessRevision,
  });
  return url + (url.includes("?") ? "&" : "?") + params;
};

export const parseItemCursor = (cursor: string) => {
  const [workspaceId, accessRevision, version, extra] = cursor.split(".");
  if (
    extra !== undefined ||
    !isWorkspaceId(workspaceId) ||
    !isAccessRevision(accessRevision) ||
    version === undefined ||
    !/^(0|[1-9]\d*)$/.test(version) ||
    !Number.isSafeInteger(Number(version))
  )
    return null;
  return { workspaceId, accessRevision, version: Number(version) };
};

export const itemVersionOf = (
  response: Response,
  header = itemsVersionHeader,
) => {
  const value = response.headers.get(header);
  if (value === null || !/^\d+$/.test(value)) return null;
  const version = Number(value);
  return Number.isSafeInteger(version) ? version : null;
};

export const workspaceItemVersionOf = (
  response: Response,
  source: ItemSource,
) => {
  const version = itemVersionOf(response);
  return isWorkspaceItemsFormat(response.headers.get(itemsFormatHeader)) &&
    response.headers.get(itemsCursorHeader) ===
      (version === null ? null : itemCursor(source, version))
    ? version
    : null;
};

// File content, object keys and drafts stay with the document and upload APIs.
// Keep the existing file version for optimistic writes and content caches.
export const IndexedFile = Schema.Struct({
  createdAt: StoredFile.fields.createdAt,
  revision: StoredFile.fields.revision,
  mediaType: StoredFile.fields.mediaType,
  size: StoredFile.fields.size,
  previewType: StoredFile.fields.previewType,
  authored: StoredFile.fields.authored,
});
export type IndexedFile = typeof IndexedFile.Type;

// The Tasks editor needs complete text for offline reads and reconciliation.
// Attachments, claim credentials and deployment internals are never included.
export const IndexedTask = Schema.Struct({
  revision: Task.fields.revision,
  createdAt: Task.fields.createdAt,
  description: Task.fields.description,
  status: Task.fields.status,
  priority: Task.fields.priority,
  dueOn: Task.fields.dueOn,
  author: Task.fields.author,
  authorName: Task.fields.authorName,
  assignee: Task.fields.assignee,
  projectId: Task.fields.projectId,
  latestRun: Task.fields.latestRun,
});
export type IndexedTask = typeof IndexedTask.Type;

// A missing description means a summary-only row. An empty description is
// valid and must be distinguishable from an incomplete project download.
export const IndexedProject = Schema.Struct({
  createdAt: Schema.Int,
  repositoryUrl: Project.fields.repositoryUrl,
  baseBranch: Project.fields.baseBranch,
  description: Schema.String.check(Schema.isMaxLength(projectDescriptionLimit)),
});
export type IndexedProject = typeof IndexedProject.Type;

const isEmail = Schema.is(PersonEmail);
export const IndexedContact = Schema.Struct({
  kind: ContactKind,
  revision: PersonId,
  name: Schema.String.check(
    Schema.isMaxLength(personNameLimit),
    Schema.makeFilter((name) => name.trim() === name),
  ),
  addresses: Schema.Array(
    Schema.String.check(
      Schema.makeFilter(
        (email) => normalizePersonEmail(email) === email && isEmail(email),
      ),
    ),
  ).check(Schema.isMaxLength(personAddressLimit)),
  domains: Schema.Array(
    Schema.String.check(
      Schema.isMaxLength(253),
      Schema.makeFilter(
        (domain) =>
          normalizeCompanyDomain(domain) === domain && isCompanyDomain(domain),
      ),
    ),
  ).check(Schema.isMaxLength(companyDomainLimit)),
  hasPhoto: Schema.Boolean,
  avatarStyle: Schema.NullOr(CompanyAvatarStyle),
}).check(
  Schema.makeFilter(({ kind, addresses, domains, avatarStyle }) =>
    kind === "person"
      ? domains.length === 0 &&
        avatarStyle === null &&
        addresses.every((address, i) => i === 0 || addresses[i - 1]! < address)
      : addresses.length === 0 && new Set(domains).size === domains.length,
  ),
);
export type IndexedContact = typeof IndexedContact.Type;
const ContactCount = Schema.NullOr(Schema.Natural).pipe(
  Schema.catchDecoding(() => Effect.succeed(Option.some(null))),
);

// Only account-readable fields belong here.
export const IndexedItem = Schema.Struct({
  ...ItemSummary.fields,
  updatedAt: Schema.Number,
  tagIds: ItemTagIds,
  view: Schema.optionalKey(SavedView),
  file: Schema.optionalKey(IndexedFile),
  task: Schema.optionalKey(IndexedTask),
  project: Schema.optionalKey(IndexedProject),
  // A bad contact detail leaves its summary and the rest of Soup readable.
  contact: Schema.optionalKey(
    Schema.NullOr(IndexedContact).pipe(
      Schema.catchDecoding(() => Effect.succeed(Option.some(null))),
    ),
  ),
  savedAt: Schema.optionalKey(Schema.Int),
}).check(
  Schema.makeFilter((item) => item.kind === "task" || item.task === undefined),
  Schema.makeFilter(
    (item) => item.kind === "project" || item.project === undefined,
  ),
  Schema.makeFilter((item) => item.kind === "file" || item.file === undefined),
  Schema.makeFilter((item) =>
    item.kind === "view"
      ? item.view?.id === item.id &&
        item.view.name === item.title &&
        item.view.updatedAt === item.updatedAt
      : item.view === undefined,
  ),
);
export type IndexedItem = typeof IndexedItem.Type;

export const ItemPair = Schema.Struct({ firstId: ItemId, secondId: ItemId });
export type ItemPair = typeof ItemPair.Type;

export const ItemIndex = Schema.Struct({
  version: Schema.Natural,
  format: Schema.optionalKey(Schema.String),
  source: Schema.optionalKey(ItemSource),
  projectsComplete: Schema.optionalKey(Schema.Boolean),
  contactsCount: Schema.optionalKey(ContactCount),
  linksComplete: Schema.optionalKey(Schema.Boolean),
  tagsComplete: Schema.optionalKey(Schema.Boolean),
  filesVersion: Schema.optionalKey(Schema.NullOr(Schema.Natural)),
  tasksVersion: Schema.optionalKey(Schema.NullOr(Schema.Natural)),
  items: Schema.Array(IndexedItem),
  relations: Schema.Array(ItemPair),
  edges: Schema.optionalKey(Schema.Array(ItemEdge)),
});
export type ItemIndex = typeof ItemIndex.Type;

export const withoutContactDetails = (items: ItemIndex["items"]) =>
  items.map((item) => {
    if (item.contact === undefined) return item;
    const { contact: _contact, ...summary } = item;
    return summary;
  });

export const sameItemSource = (
  first: ItemSourceRef | undefined,
  second: ItemSourceRef,
) =>
  first?.workspaceId === second.workspaceId &&
  first.accessRevision === second.accessRevision;

export const WorkspaceItemSync = Schema.Struct({
  source: ItemSource,
  status: Schema.Literals([
    "syncing",
    "ready",
    "unavailable",
    "checking-access",
    "access-lost",
  ]),
  progress: Schema.Natural,
  snapshot: Schema.NullOr(ItemIndex),
});
export type WorkspaceItemSync = typeof WorkspaceItemSync.Type;

// A null counter means a coverage gap. Only a complete download at a
// later cursor can restore trust. Undefined means no counter was supplied.
export const mergeCollectionVersion = (
  previous: number | null | undefined,
  incoming: number | null | undefined,
) => {
  if (previous === null || incoming === null) return null;
  if (previous === undefined) return incoming;
  return incoming === undefined ? previous : Math.max(previous, incoming);
};

// At the same cursor, a new worker can add missing metadata, and a no-op
// tag rename can advance both collection counters without changing an item.
export const mergeItemCoverage = (
  previous: ItemIndex,
  index: ItemIndex,
): ItemIndex => {
  if (
    previous.format !== index.format ||
    (index.source && !sameItemSource(previous.source, index.source))
  )
    return index;
  const links =
    index.linksComplete === false && previous.linksComplete !== false;
  const tags = index.tagsComplete === false && previous.tagsComplete !== false;
  const projectsComplete =
    previous.projectsComplete === false
      ? false
      : (index.projectsComplete ?? previous.projectsComplete);
  const filesVersion = mergeCollectionVersion(
    previous.filesVersion,
    index.filesVersion,
  );
  const tasksVersion = mergeCollectionVersion(
    previous.tasksVersion,
    index.tasksVersion,
  );
  const contactsCount =
    previous.contactsCount === null || index.contactsCount === null
      ? null
      : (index.contactsCount ?? previous.contactsCount);
  if (
    !links &&
    !tags &&
    previous.projectsComplete === projectsComplete &&
    previous.contactsCount === contactsCount &&
    previous.filesVersion === filesVersion &&
    previous.tasksVersion === tasksVersion
  )
    return previous;
  const backfill =
    (previous.projectsComplete === undefined && projectsComplete === true) ||
    (previous.filesVersion === undefined && filesVersion != null) ||
    (previous.tasksVersion === undefined && tasksVersion != null);
  const items = backfill ? index.items : previous.items;
  return {
    ...previous,
    ...(links ? { linksComplete: false } : {}),
    ...(tags ? { tagsComplete: false } : {}),
    ...(projectsComplete !== undefined ? { projectsComplete } : {}),
    ...(contactsCount !== undefined ? { contactsCount } : {}),
    ...(filesVersion !== undefined ? { filesVersion } : {}),
    ...(tasksVersion !== undefined ? { tasksVersion } : {}),
    items: contactsCount === null ? withoutContactDetails(items) : items,
  };
};

export const ItemChange = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("item"),
    id: ItemId,
    value: Schema.NullOr(IndexedItem),
  }),
  // Only the compatibility response for older clients has catalog entries.
  Schema.Struct({
    kind: Schema.Literal("tag"),
    id: ItemId,
    value: Schema.NullOr(Tag),
  }),
  Schema.Struct({
    kind: Schema.Literal("related"),
    ...ItemPair.fields,
    linked: Schema.Boolean,
  }),
  Schema.Struct({ ...ItemEdge.fields, linked: Schema.Boolean }),
]);
export type ItemChange = typeof ItemChange.Type;

export const ItemPage = Schema.Struct({
  version: Schema.Natural,
  projectsComplete: Schema.optionalKey(Schema.Boolean),
  contactsCount: Schema.optionalKey(ContactCount),
  linksComplete: Schema.optionalKey(Schema.Boolean),
  tagsComplete: Schema.optionalKey(Schema.Boolean),
  filesVersion: Schema.optionalKey(Schema.NullOr(Schema.Natural)),
  tasksVersion: Schema.optionalKey(Schema.NullOr(Schema.Natural)),
  more: Schema.Boolean,
  changes: Schema.Array(ItemChange).check(Schema.isMaxLength(itemPageRecords)),
});
export type ItemPage = typeof ItemPage.Type;
