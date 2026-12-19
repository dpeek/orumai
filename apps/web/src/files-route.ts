import { Option } from "effect";
import { Route, UiSchema } from "effect/ui";
import { fileSelectionHash } from "./collection-location.ts";
import { fileListPath, type FileCategory } from "./files-contract.ts";
import { WorkspaceItemRef } from "./item-reference-contract.ts";
import { ItemId } from "./items-contract.ts";

const params = { id: ItemId };
export const FilesRoute = Route.union({
  All: Route.make(fileListPath("all")),
  Images: Route.make(fileListPath("image")),
  Documents: Route.make(fileListPath("document")),
  File: Route.make(`${fileListPath("all")}/:id`, { params }),
  Image: Route.make(`${fileListPath("image")}/:id`, { params }),
  Document: Route.make(`${fileListPath("document")}/:id`, { params }),
});

const categories = {
  All: "all",
  Images: "image",
  Documents: "document",
  File: "all",
  Image: "image",
  Document: "document",
} as const;

export const fileRouteFor = (pathname: string) =>
  Option.getOrNull(
    Option.map(FilesRoute.parse(pathname), ({ _tag, params }) => ({
      category: categories[_tag],
      id: "id" in params ? params.id : null,
    })),
  );

const lists = {
  all: FilesRoute.All,
  image: FilesRoute.Images,
  document: FilesRoute.Documents,
};
const details = {
  all: FilesRoute.File,
  image: FilesRoute.Image,
  document: FilesRoute.Document,
};

export const fileCategoryHref = (category: FileCategory) =>
  lists[category].href();

export const FileSelection = UiSchema.TaggedEnum({
  Personal: { id: ItemId },
  Workspace: WorkspaceItemRef.fields,
});
export type FileSelection = typeof FileSelection.Type;

export const fileSelectionHref = (
  category: FileCategory,
  selection: FileSelection,
  savedViewHref?: (id?: string) => string,
) =>
  FileSelection.match(selection, {
    Personal: ({ id }) =>
      savedViewHref?.(id) ?? details[category].href({ params: { id } }),
    Workspace: (ref) => fileCategoryHref(category) + fileSelectionHash(ref),
  });
