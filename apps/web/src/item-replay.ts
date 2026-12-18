import { contactsFromItems } from "./item-contacts.ts";
import type { ItemEdge } from "./item-relations-contract.ts";
import {
  hasDirectoryProjection,
  isCatalogFormat,
  itemFormatOffer,
  mergeCollectionVersion,
  withoutContactDetails,
  type ItemIndex,
  type ItemPage,
  type ItemPair,
} from "./item-sync-contract.ts";

const pairKey = ({ firstId, secondId }: ItemPair) => `${firstId}:${secondId}`;
const edgeKey = ({ kind, sourceId, targetId }: ItemEdge) =>
  `${kind}:${sourceId}:${targetId}`;
const copyIndex = (index: ItemIndex | null) => ({
  items: new Map(index?.items.map((item) => [item.id, item])),
  relations: new Map(index?.relations.map((pair) => [pairKey(pair), pair])),
  edges: new Map(index?.edges?.map((edge) => [edgeKey(edge), edge])),
});

export function* replayItems(
  confirmed: ItemIndex | null,
  expectedFormat?: string | null,
): Generator<
  number,
  ItemIndex,
  { current: boolean; format: string | null; page: ItemPage }
> {
  let version = confirmed?.version ?? 0;
  let linksComplete: boolean | undefined;
  let tagsComplete: boolean | undefined;
  let projectsComplete: boolean | undefined;
  let filesVersion: number | null | undefined;
  let tasksVersion: number | null | undefined;
  let contactsCount: number | null | undefined;
  let responseFormat = expectedFormat;
  let catalogFormat: ItemIndex["format"];
  // Old workers can still send a tag and its item on separate pages. Check
  // for disagreement only after the whole download. Only items own data.
  const legacyTags = new Map<string, string | null>();
  let draft: ReturnType<typeof copyIndex> | undefined;
  while (true) {
    // During a rolling update an earlier page can contain only summaries.
    // Never certify it with the counters from a newer worker's final page.
    const { current, format, page } = yield version;
    if (responseFormat !== undefined && format !== responseFormat)
      throw new Error("Item format changed between pages");
    responseFormat = format;
    catalogFormat = isCatalogFormat(format)
      ? itemFormatOffer(format)
      : undefined;
    if (confirmed && confirmed.format !== catalogFormat)
      return yield* replayItems(null, format);
    if (!page.more) {
      linksComplete = page.linksComplete;
      tagsComplete = page.tagsComplete;
      projectsComplete = page.projectsComplete;
      filesVersion = page.filesVersion;
      tasksVersion = page.tasksVersion;
      if (hasDirectoryProjection(format)) {
        contactsCount = page.contactsCount ?? null;
        // Repair an incomplete download from zero after a new publication.
        // An idle check may invalidate an index, but cannot fill its gaps.
        if (confirmed?.contactsCount === null && contactsCount !== null) {
          if (page.version > confirmed.version)
            return yield* replayItems(null, format);
          contactsCount = null;
        }
      }
      // An older worker omitted collection details. Rebuild once when a
      // current worker becomes available, including on an idle poll.
      if (
        confirmed &&
        confirmed.version > 0 &&
        ((confirmed.projectsComplete === undefined &&
          (current || projectsComplete !== undefined)) ||
          (confirmed.filesVersion === undefined &&
            (current || filesVersion !== undefined)) ||
          (confirmed.tasksVersion === undefined &&
            (current || tasksVersion !== undefined)))
      )
        return yield* replayItems(null, format);
    }
    if (!page.changes.length && !page.more && page.version === version) {
      if (!draft && confirmed && version > 0) {
        // Idle counters can advance a complete snapshot but cannot repair gaps.
        projectsComplete =
          confirmed.projectsComplete === false
            ? false
            : (projectsComplete ?? confirmed.projectsComplete);
        filesVersion = mergeCollectionVersion(
          confirmed.filesVersion,
          filesVersion,
        );
        tasksVersion = mergeCollectionVersion(
          confirmed.tasksVersion,
          tasksVersion,
        );
      }
      if (
        confirmed &&
        !draft &&
        confirmed.projectsComplete === projectsComplete &&
        confirmed.contactsCount === contactsCount &&
        confirmed.filesVersion === filesVersion &&
        confirmed.tasksVersion === tasksVersion &&
        (tagsComplete === undefined ||
          confirmed.tagsComplete === tagsComplete) &&
        (linksComplete === undefined ||
          confirmed.linksComplete === linksComplete)
      )
        return confirmed;
      if (!draft) {
        tagsComplete ??= confirmed?.tagsComplete;
        linksComplete ??= confirmed?.linksComplete;
      }
      draft ??= copyIndex(confirmed);
      break;
    }
    if (!page.changes.length || page.version <= version)
      throw new Error("Invalid item change cursor");

    // Copy only on a real change. A failed page discards the whole draft.
    draft ??= copyIndex(confirmed);
    for (const change of page.changes) {
      if (change.kind === "related") {
        const { firstId, secondId } = change;
        if (change.linked)
          draft.relations.set(pairKey(change), { firstId, secondId });
        else draft.relations.delete(pairKey(change));
      } else if (change.kind === "dependency") {
        const { linked, ...edge } = change;
        if (linked) draft.edges.set(edgeKey(edge), edge);
        else draft.edges.delete(edgeKey(edge));
      } else if (change.kind === "item") {
        if (change.value) {
          if (change.value.id !== change.id)
            throw new Error("Invalid item change key");
          draft.items.set(change.id, change.value);
        } else draft.items.delete(change.id);
      } else {
        legacyTags.set(change.id, change.value?.name ?? null);
      }
    }
    version = page.version;
    if (!page.more) break;
  }
  if (!draft) return confirmed ?? { version, items: [], relations: [] };
  for (const [id, name] of legacyTags) {
    const item = draft.items.get(id);
    if ((item?.kind === "tag" ? item.title : null) !== name) {
      tagsComplete = false;
      break;
    }
  }
  const index: ItemIndex = {
    version,
    ...(catalogFormat === undefined ? {} : { format: catalogFormat }),
    ...(linksComplete === undefined ? {} : { linksComplete }),
    ...(tagsComplete === undefined ? {} : { tagsComplete }),
    ...(projectsComplete === undefined ? {} : { projectsComplete }),
    ...(contactsCount === undefined ? {} : { contactsCount }),
    ...(filesVersion === undefined ? {} : { filesVersion }),
    ...(tasksVersion === undefined ? {} : { tasksVersion }),
    items: [...draft.items.values()],
    relations: [...draft.relations.values()],
    ...(draft.edges.size ? { edges: [...draft.edges.values()] } : {}),
  };
  if (contactsCount !== undefined && !contactsFromItems(index))
    return {
      ...index,
      contactsCount: null,
      items: withoutContactDetails(index.items),
    };
  return index;
}
