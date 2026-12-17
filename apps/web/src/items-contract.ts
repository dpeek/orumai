import { workspacePath } from "@orumai/core";
import { Schema } from "effect";

export const ItemId = Schema.String.check(Schema.isUUID(4));
// Only register summaries every authorized reader of the source can see.
// Records with narrower grants (e.g. Mail) stay outside this feed.
// See doc/soup-item-kinds.md for the migration and compatibility checks.
export type ItemRegistration = {
  label: string;
  plural: string;
  search: string;
  searchChoice: boolean;
  browse: boolean;
  taggable: boolean;
  // Can an embedded editor fetch its own data, or does it need an index row?
  editor: "fetch" | "indexed" | "none";
  // Revisioned details can change without changing the title or timestamp.
  // Saved views publish when their definition becomes visible.
  publication: "item" | "revision" | "view";
  // A null field means there is no separate collection coverage signal.
  coverage: `${string}Complete` | `${string}Version` | null;
};

export const itemCatalog = {
  contact: {
    label: "Contact",
    plural: "Contacts",
    search: "contacts",
    searchChoice: false,
    browse: false,
    taggable: false,
    editor: "none",
    publication: "revision",
    coverage: null,
  },
  file: {
    label: "File",
    plural: "Files",
    search: "files",
    searchChoice: true,
    browse: false,
    taggable: true,
    editor: "fetch",
    publication: "revision",
    coverage: "filesVersion",
  },
  link: {
    label: "Link",
    plural: "Links",
    search: "links",
    searchChoice: true,
    browse: true,
    taggable: false,
    editor: "indexed",
    publication: "item",
    coverage: "linksComplete",
  },
  project: {
    label: "Project",
    plural: "Projects",
    search: "projects",
    searchChoice: true,
    browse: true,
    taggable: false,
    editor: "fetch",
    publication: "revision",
    coverage: "projectsComplete",
  },
  tag: {
    label: "Tag",
    plural: "Tags",
    search: "tags",
    searchChoice: false,
    browse: true,
    taggable: false,
    editor: "indexed",
    publication: "item",
    coverage: "tagsComplete",
  },
  task: {
    label: "Task",
    plural: "Tasks",
    search: "tasks",
    searchChoice: true,
    browse: false,
    taggable: true,
    editor: "fetch",
    publication: "revision",
    coverage: "tasksVersion",
  },
  view: {
    label: "View",
    plural: "Views",
    search: "views",
    searchChoice: false,
    browse: true,
    taggable: false,
    editor: "none",
    publication: "view",
    coverage: null,
  },
} as const satisfies Record<string, ItemRegistration>;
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
