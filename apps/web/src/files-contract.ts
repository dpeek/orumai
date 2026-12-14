import { workspacePath } from "@orumai/core";
import { FileMetadata } from "@orumai/core/files";
import { Schema } from "effect";
import { ItemId, ItemTagIds, Tag } from "./items-contract.ts";

export const filesPath = `${workspacePath}/files`;
export const filesApi = "/api/files";
export const filesAccountHeader = "x-orumai-files-account";
export const filesChanged = "files.changed";
export const FileCategory = Schema.Literals(["all", "image", "document"]);
export type FileCategory = typeof FileCategory.Type;
export const fileListPath = (category: FileCategory) =>
  category === "all" ? filesPath : `${filesPath}/${category}s`;
export const filePath = (id: string, category: FileCategory = "all") =>
  `${fileListPath(category)}/${id}`;
export const fileApi = (id: string) => `${filesApi}/${id}` as const;
export const fileNameApi = (id: string) => `${fileApi(id)}/name` as const;
export const fileDocumentsApi = `${filesApi}/documents`;
export const fileDocumentApi = (id: string) =>
  `${fileApi(id)}/document` as const;
export const fileImagesApi = (id: string) =>
  `${fileDocumentApi(id)}/images` as const;
export const fileImageApi = (id: string, imageId: string) =>
  `${fileImagesApi(id)}/${imageId}` as const;
export const fileContentApi = (id: string, action: "preview" | "download") =>
  `${fileApi(id)}/${action}` as const;

export const FileRoute = Schema.Struct({
  id: Schema.NullOr(ItemId),
  category: FileCategory,
});
export const fileRouteFor = (
  pathname: string,
): typeof FileRoute.Type | null => {
  const path = pathname.replace(/\/$/u, "");
  for (const category of FileCategory.literals) {
    const list = fileListPath(category);
    if (path === list) return { id: null, category };
    const id = path.slice(list.length + 1);
    if (path.startsWith(`${list}/`) && Schema.is(ItemId)(id))
      return { id, category };
  }
  return null;
};

export const fileUploadLimit = 16 * 1024 * 1024;
export const fileNameHeader = "x-oneapp-filename";
export const fileNameLimit = 255;
export const FileName = Schema.NonEmptyString.check(
  Schema.isMaxLength(fileNameLimit),
  Schema.isPattern(/^[^/\p{Cc}]+$/u),
);
export const filePreviewRevisionHeader = "x-orumai-file-revision";
export const ImagePreviewType = Schema.Literals([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);
export const FilePreviewType = Schema.Union([
  ImagePreviewType,
  Schema.Literal("application/pdf"),
]);
export const StoredFile = Schema.Struct({
  ...FileMetadata.fields,
  id: ItemId,
  revision: ItemId,
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
  tagIds: ItemTagIds,
  previewType: Schema.NullOr(FilePreviewType),
  authored: Schema.Boolean,
});
export type StoredFile = typeof StoredFile.Type;
export const FileIndex = Schema.Struct({
  files: Schema.Array(StoredFile),
  tags: Schema.Array(Tag),
  version: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export const removedAuthoredFiles = (
  before: typeof FileIndex.Type,
  after: typeof FileIndex.Type,
) => {
  const current = new Set(after.files.map(({ id }) => id));
  return before.files
    .filter(({ id, authored }) => authored && !current.has(id))
    .map(({ id }) => id);
};
export const FileTagUpdate = Schema.Struct({
  revision: ItemId,
  tagIds: ItemTagIds,
});
export const FileRename = Schema.Struct({
  revision: ItemId,
  name: FileName.check(
    Schema.isPattern(/\S/u),
    Schema.isPattern(/^[^\p{Cs}]+$/u),
  ),
});
export const FileDeletion = Schema.Struct({ revision: ItemId });
export const documentTitleLimit = 200;
export const documentMarkdownLimit = 20_000;
export const DocumentTitle = Schema.NonEmptyString.check(
  Schema.isTrimmed(),
  Schema.isMaxLength(documentTitleLimit),
);
export const DocumentMarkdown = Schema.String.check(
  Schema.isMaxLength(documentMarkdownLimit),
);
export const FileDocument = Schema.Struct({
  file: StoredFile,
  markdown: DocumentMarkdown,
});
export type FileDocument = typeof FileDocument.Type;
export const FileDocumentCreate = Schema.Struct({
  id: Schema.optionalKey(ItemId),
  title: Schema.optionalKey(DocumentTitle),
  markdown: Schema.optionalKey(DocumentMarkdown),
  tagIds: Schema.optionalKey(ItemTagIds),
});
export const FileDocumentUpdate = Schema.Struct({
  revision: ItemId,
  title: DocumentTitle,
  markdown: DocumentMarkdown,
});
export const fileImageKey = (account: string, id: string, image: string) =>
  `document-images/${account}/${id}/${image}`;
