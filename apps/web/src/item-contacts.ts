import { Schema } from "effect";
import { PersonId, type Person } from "./people-contract.ts";
import { compareBinary } from "./replica-records.ts";
import {
  IndexedContact,
  sameItemSource,
  type IndexedItem,
  type ItemIndex,
  type ItemSource,
  type WorkspaceItemSync,
} from "./item-sync-contract.ts";

const validContact = Schema.is(IndexedContact);
const validPersonId = Schema.is(PersonId);

export const directoryContact = ({
  id,
  kind,
  title,
  tagIds,
  contact,
}: IndexedItem): Person | null => {
  if (
    kind !== "contact" ||
    tagIds.length ||
    !validPersonId(id) ||
    !validContact(contact)
  )
    return null;
  const { name, revision, domains, addresses, avatarStyle, hasPhoto } = contact;
  const company = contact.kind === "company";
  if (
    title !==
    (name || (company ? domains[0] : addresses[0]) || "Unnamed contact")
  )
    return null;
  return {
    id,
    name,
    revision,
    // Contact photo reads also accept the current revision as a display handle.
    photo: hasPhoto ? revision : null,
    self: false,
    addresses,
    managedAddresses: [],
    ...(company
      ? {
          kind: "company",
          domains,
          iconDomain: domains[0] ?? null,
          ...(avatarStyle ? { avatarStyle } : {}),
        }
      : {}),
  };
};

export const contactsFromItems = (
  index: ItemIndex | null,
): readonly Person[] | null => {
  if (index?.contactsCount == null || index.source?.initial === false)
    return null;
  const ids = new Set<string>();
  const people = new Map<string, Person>();
  for (const item of index.items) {
    if (ids.has(item.id)) return null;
    ids.add(item.id);
    if (item.kind !== "contact") continue;
    const person = directoryContact(item);
    if (!person) return null;
    people.set(item.id, person);
  }
  return people.size === index.contactsCount
    ? [...people.values()].sort((a, b) => compareBinary(a.id, b.id))
    : null;
};

export const contactDirectorySource = ({
  initialIndex,
  sources,
  workspaceSync,
  failed,
}: {
  initialIndex: ItemIndex | null;
  sources: readonly ItemSource[] | null;
  workspaceSync: Readonly<Record<string, WorkspaceItemSync>>;
  failed: boolean;
}) => {
  const initial = sources?.find(
    (source) => source.initial && source.writable !== false,
  );
  if (sources && !initial) return { _tag: "Denied" } as const;
  const scope = initial ?? initialIndex?.source;
  const sync = scope
    ? workspaceSync[scope.workspaceId]
    : Object.values(workspaceSync).find(({ source }) => source.initial);
  if (sync && (!scope || sameItemSource(scope, sync.source))) {
    if (sync.status === "access-lost") return { _tag: "Denied" } as const;
    if (sync.status === "checking-access") return { _tag: "Pending" } as const;
  }
  const index =
    initialIndex?.source?.initial === false ||
    (initial && !sameItemSource(initialIndex?.source, initial))
      ? null
      : initialIndex;
  const people = contactsFromItems(index);
  if (people && index)
    return { _tag: "Confirmed", version: index.version, people } as const;
  return initial || index || failed
    ? ({ _tag: "Fallback" } as const)
    : ({ _tag: "Pending" } as const);
};
