import { workspacePath } from "@orumai/core";
import { Schema } from "effect";

export const ItemId = Schema.String.check(Schema.isUUID(4));
// Register only summaries readable by the whole account. Anything requiring
// extra grants (e.g. mail) has its own access check and stays out of this feed.
// "browse" allows an empty query to list this kind in workspace Search.
export const itemCatalog = {
  file: { label: "File", search: "files", browse: false, taggable: true },
  link: { label: "Link", search: "links", browse: true, taggable: false },
  project: {
    label: "Project",
    search: "projects",
    browse: true,
    taggable: false,
  },
  tag: { label: "Tag", search: "tags", browse: true, taggable: false },
  task: { label: "Task", search: "tasks", browse: false, taggable: true },
  view: { label: "View", search: "views", browse: true, taggable: false },
} as const;
export type ItemKind = keyof typeof itemCatalog;
export const itemKinds = Object.keys(itemCatalog) as ItemKind[];

export const linksPage = `${workspacePath}/links`;
export const savedLinkPath = (id: string) => `${linksPage}/${id}`;
export const tagsPage = `${workspacePath}/tags`;
export const tagPath = (id: string) => `${tagsPage}/${id}`;

export const ItemSummary = Schema.Struct({
  id: ItemId,
  kind: Schema.Literals(itemKinds),
  title: Schema.String,
});
export type ItemSummary = typeof ItemSummary.Type;
export const itemTagLimit = 32;
export const ItemTagIds = Schema.Array(ItemId).check(
  Schema.isMaxLength(itemTagLimit),
);
export const tagsApi = "/api/tags";
export const tagsChanged = "tags.changed";
export const tagApi = (id: string) => `${tagsApi}/${id}` as const;
export const tagNameLimit = 48;
export const TagName = Schema.NonEmptyString.check(
  Schema.isTrimmed(),
  Schema.isMaxLength(tagNameLimit),
);
export const Tag = Schema.Struct({ id: ItemId, name: TagName });
export type Tag = typeof Tag.Type;
export const TagCreate = Schema.Struct({ name: TagName });
export const normalizeTagName = (name: string) => name.normalize("NFKC").trim();
export const tagNameKey = (name: string) =>
  normalizeTagName(name).toLowerCase();
