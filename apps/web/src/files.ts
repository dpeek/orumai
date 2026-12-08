import {
  Dialog,
  ItemActionMenu,
  MultiCombobox,
  Popover,
  Sheet,
} from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, Dom, Update } from "foldkit";
import { focus } from "foldkit/dom";
import { defineMessageUnion } from "foldkit/message";
import {
  fileApi,
  fileContentApi,
  fileDocumentApi,
  fileDocumentsApi,
  fileImageApi,
  fileNameApi,
  DocumentMarkdown,
  DocumentTitle,
  FileCategory,
  FileDeletion,
  FileDocument,
  FileDocumentCreate,
  FileDocumentUpdate,
  FileIndex,
  FileName,
  FileRename,
  ImagePreviewType,
  fileNameHeader,
  filesApi,
  fileUploadLimit,
  removedAuthoredFiles,
  StoredFile,
} from "./files-contract.ts";
import {
  ItemId,
  ItemTagIds,
  itemTagLimit,
  Tag,
  TagName,
  tagsApi,
} from "./items-contract.ts";
import { readSessionChange } from "./browser-session-change.ts";
import {
  cacheDocument,
  readCachedDocument,
  removeCachedDocuments,
} from "./file-document-cache.ts";
import { removeCachedImagePreview } from "./file-image-preview-cache.ts";
import { filesAccountHeader } from "./files-sync-contract.ts";
import * as Edits from "./file-document-edits.ts";
import { imageUploadLimit, invalidImage } from "./image-upload.ts";
import { InlineImagePaste } from "./markdown-editor-contract.ts";
import { clearTagChoice, createTagPrefix, tagChoices } from "./tag-picker.ts";
import { checkIndex } from "./workspace-changes.ts";
import {
  isWorkspaceSplit,
  readWorkspaceLayout,
  SaveWorkspaceSplitView,
  WorkspaceLayout,
  workspaceLayoutMessages,
} from "./workspace.ts";

export const createUploadInputId = "create-file-upload";
export const fileDeleteDialogId = "file-delete-dialog";
export const creationTitleId = "file-create-title";
export const fileActionsId = "file-actions";
export const renameFileButtonId = "rename-file-button";
export const fileActionMenu = ItemActionMenu.create<"open" | "download">();
const closedActions = ItemActionMenu.init(fileActionsId);
const splitViewKey = "orumai.files.splitView";
const Creation = Schema.Struct({
  id: ItemId,
  title: Schema.String,
  markdown: Schema.String,
  tagIds: ItemTagIds,
  error: Schema.NullOr(Schema.String),
});
const TagPicker = Schema.Struct({
  popover: Popover.Model,
  search: MultiCombobox.Model,
});
export const tagPickerId = (id: string) => `file-tags-${id}`;

export const openUploadPicker = () => {
  const input = document.getElementById(createUploadInputId);
  if (!(input instanceof HTMLInputElement) || input.disabled) return;
  if (typeof input.showPicker === "function") input.showPicker();
  else input.click();
};

export const filterOptionsId = "file-filter-options";
const closedFilterMenu = {
  filterPopover: Popover.init({ id: "file-filters" }),
  tagOptionsOpen: false,
};
const Operation = Schema.Union([
  Schema.TaggedStruct("Load", {}),
  Schema.TaggedStruct("CreateDocument", {
    input: FileDocumentCreate,
  }),
  Schema.TaggedStruct("AddDraftTag", { id: ItemId, name: TagName }),
  Schema.TaggedStruct("ReadDocument", {
    id: ItemId,
    revision: ItemId,
  }),
  Schema.TaggedStruct("SaveDocument", {
    id: ItemId,
    input: FileDocumentUpdate,
  }),
  Schema.TaggedStruct("Delete", { id: ItemId, input: FileDeletion }),
  Schema.TaggedStruct("Upload", {}),
  Schema.TaggedStruct("Rename", { id: ItemId, input: FileRename }),
  Schema.TaggedStruct("Tags", {
    id: ItemId,
    revision: ItemId,
    tagIds: ItemTagIds,
    newTagName: Schema.optionalKey(TagName),
  }),
]);
type Operation = typeof Operation.Type;
export const Session = Schema.Struct({ accountId: Schema.String, id: ItemId });
const DocumentRevision = Schema.Struct({ id: ItemId, revision: ItemId });

// Commands can outlive the Files model. The storage marker also fences
// commands in other tabs before the session change event reaches them.
let activeSession: {
  id: string;
  version: string | null;
  lifetime: AbortController;
} | null = null;

export const sessionSignal = (session: typeof Session.Type) => {
  if (
    activeSession?.id !== session.id ||
    activeSession.version !== readSessionChange()
  )
    return AbortSignal.abort();
  return activeSession.lifetime.signal;
};

export const Model = Schema.Struct({
  session: Schema.NullOr(Session),
  index: Schema.NullOr(FileIndex),
  layout: WorkspaceLayout,
  selectedId: Schema.NullOr(ItemId),
  category: FileCategory,
  tagFilter: Schema.NullOr(ItemId),
  actions: ItemActionMenu.Model,
  categorySheet: Sheet.Model,
  filterPopover: Popover.Model,
  tagOptionsOpen: Schema.Boolean,
  tagPicker: Schema.NullOr(TagPicker),
  creation: Schema.NullOr(Creation),
  rename: Schema.NullOr(
    Schema.Struct({
      id: ItemId,
      revision: ItemId,
      name: Schema.String,
      error: Schema.NullOr(Schema.String),
    }),
  ),
  previewFailed: Schema.Boolean,
  documents: Schema.Record(ItemId, Edits.Draft),
  editingRawMarkdown: Schema.Boolean,
  documentLoadFailed: Schema.NullOr(DocumentRevision),
  deleteDialog: Dialog.Model,
  deletion: Schema.NullOr(
    Schema.Struct({
      id: ItemId,
      revision: ItemId,
      name: Schema.String,
      completed: Schema.Boolean,
      error: Schema.NullOr(Schema.String),
    }),
  ),
  request: Schema.NullOr(Schema.Struct({ id: ItemId, operation: Operation })),
  refreshRequest: Schema.NullOr(ItemId),
  refreshPending: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});
export type Model = typeof Model.Type;
export const initial: Model = {
  session: null,
  index: null,
  layout: { wide: false, split: false },
  selectedId: null,
  category: "all",
  tagFilter: null,
  actions: closedActions,
  categorySheet: Sheet.init({ id: "file-categories" }),
  ...closedFilterMenu,
  tagPicker: null,
  creation: null,
  rename: null,
  previewFailed: false,
  documents: {},
  editingRawMarkdown: false,
  documentLoadFailed: null,
  deleteDialog: Dialog.init({ id: fileDeleteDialogId }),
  deletion: null,
  request: null,
  refreshRequest: null,
  refreshPending: false,
  error: null,
};

export const init = (accountId?: string): Model => {
  activeSession?.lifetime.abort();
  const session = accountId ? { id: crypto.randomUUID(), accountId } : null;
  activeSession = session && {
    id: session.id,
    version: readSessionChange(),
    lifetime: new AbortController(),
  };
  return { ...initial, session, layout: readWorkspaceLayout(splitViewKey) };
};

export const isListVisible = (model: Model) =>
  model.selectedId === null || isWorkspaceSplit(model.layout);

export const Message = defineMessageUnion({
  Left: {},
  DocumentCacheUpdated: {},
  Opened: {
    id: Schema.NullOr(ItemId),
    category: FileCategory,
    refresh: Schema.Boolean,
  },
  ...workspaceLayoutMessages,
  ToggledSplitView: {},
  Retried: {},
  ReplicaChanged: { accountId: Schema.String, index: FileIndex },
  ReplicaUnavailable: { accountId: Schema.String },
  ReplicaDenied: { accountId: Schema.String },
  RefreshRequested: {},
  RefreshCompleted: {
    check: ItemId,
    result: Schema.Union([
      FileIndex,
      Schema.Literals(["unchanged", "expired"]),
    ]),
  },
  FocusUpdated: {},
  GotActionMenu: { message: ItemActionMenu.Message },
  Unmounted: {},
  ActivatedFileAction: {},
  PickedFile: { selected: Schema.Boolean },
  GotCategorySheetMessage: { message: Sheet.Message },
  GotFilterPopoverMessage: { message: Popover.Message },
  OpenedTagFilterOptions: { focusOptions: Schema.Boolean },
  ClosedTagFilterOptions: {},
  SelectedTagFilter: { value: Schema.NullOr(ItemId) },
  ClearedTagFilter: {},
  GotTagPopoverMessage: { id: ItemId, message: Popover.Message },
  GotTagSearchMessage: { id: ItemId, message: MultiCombobox.Message },
  PreviewReady: { id: ItemId },
  PreviewFailed: { id: ItemId },
  ImagePreviewFailed: { ...DocumentRevision.fields, sessionId: ItemId },
  ImagePreviewDenied: { ...DocumentRevision.fields, sessionId: ItemId },
  ImagePreviewRemoved: {},
  OpenedCreate: {},
  ClosedCreate: {},
  DismissedCreate: {},
  EditedCreation: { field: Edits.Field, value: Schema.String },
  CreatedDocument: {},
  DraftTagAdded: { request: ItemId, tag: Tag },
  LookedUpDocument: {
    request: ItemId,
    markdown: Schema.NullOr(DocumentMarkdown),
  },
  DocumentLoaded: { request: ItemId, document: FileDocument },
  DocumentSaved: {
    request: ItemId,
    document: FileDocument,
    conflict: Schema.Boolean,
  },
  ToggledRawMarkdown: { id: ItemId },
  EditedDocument: { id: ItemId, field: Edits.Field, value: Schema.String },
  BlurredDocument: { id: ItemId },
  DocumentDebounced: { id: ItemId, timer: ItemId },
  RetriedDocument: { id: ItemId },
  DiscardedDocumentEdits: { id: ItemId },
  PickedDocumentImage: { documentId: ItemId, ...InlineImagePaste.fields },
  FinishedDocumentImage: {
    sessionId: ItemId,
    documentId: ItemId,
    id: ItemId,
    outcome: Schema.Union([Schema.Literal(true), Schema.String]),
    expired: Schema.Boolean,
  },
  RequestedDelete: {},
  ConfirmedDelete: {},
  GotDeleteDialogMessage: { message: Dialog.Message },
  Deleted: { request: ItemId, id: ItemId },
  DeleteConflict: { request: ItemId, file: StoredFile },
  Loaded: { request: ItemId, index: FileIndex },
  Uploaded: { request: ItemId, file: StoredFile },
  OpenedRename: {},
  EditedRename: { name: Schema.String },
  SubmittedRename: {},
  CanceledRename: {},
  Renamed: {
    request: ItemId,
    file: StoredFile,
    conflict: Schema.Boolean,
  },
  SavedTags: {
    request: ItemId,
    file: StoredFile,
    tag: Schema.NullOr(Tag),
    conflict: Schema.Boolean,
  },
  Failed: { request: ItemId, error: Schema.String },
  SessionExpired: { request: ItemId },
});
export type Message = typeof Message.Type;
export const OutMessage = defineMessageUnion({
  OpenFile: { id: ItemId, category: FileCategory },
  OpenList: { mode: Schema.Literals(["push", "replace"]) },
  UploadFailed: { error: Schema.String },
  SessionExpired: {},
});
export type OutMessage = typeof OutMessage.Type;

const OpenFileRow = Command.define("OpenFileRow", {
  args: { id: ItemId },
  messages: [Message.ActivatedFileAction],
  execute: ({ id }) =>
    Dom.clickElement(
      `#${CSS.escape(ItemActionMenu.rowLinkId(fileActionsId, id))}`,
    ).pipe(Effect.ignore, Effect.as(Message.ActivatedFileAction())),
});

const DownloadFileRow = Command.define("DownloadFileRow", {
  args: { id: ItemId, name: FileName },
  messages: [Message.ActivatedFileAction],
  execute: ({ id, name }) =>
    Effect.sync(() => {
      const link = document.createElement("a");
      link.href = fileContentApi(id, "download");
      link.download = name;
      link.click();
      return Message.ActivatedFileAction();
    }),
});

const writeJson = (
  method: "POST" | "PUT" | "DELETE",
  value: unknown,
): RequestInit => ({
  method,
  headers: { "content-type": "application/json", "x-effect-auth-csrf": "1" },
  body: JSON.stringify(value),
});
const fileHeaderSelector = ".files-workspace > .workspace-header";
const FocusFileHeader = Command.define("FocusFileHeader", {
  messages: [Message.FocusUpdated],
  execute: focus(fileHeaderSelector, {
    preventScroll: true,
  }).pipe(Effect.ignore, Effect.as(Message.FocusUpdated())),
});
const FocusDeleteTrigger = Command.define("FocusFileDeleteTrigger", {
  messages: [Message.FocusUpdated],
  execute: focus(
    `button[aria-controls="${fileDeleteDialogId}"]:not(:disabled)`,
    {
      preventScroll: true,
    },
  ).pipe(
    Effect.catch(() => focus(fileHeaderSelector, { preventScroll: true })),
    Effect.ignore,
    Effect.as(Message.FocusUpdated()),
  ),
});
const FocusRenameButton = Command.define("FocusRenameFileButton", {
  messages: [Message.FocusUpdated],
  execute: focus(`#${renameFileButtonId}`, { preventScroll: true }).pipe(
    Effect.ignore,
    Effect.as(Message.FocusUpdated()),
  ),
});
const FocusTagFilter = Command.define("FocusFileTagFilter", {
  args: { target: Schema.Literals(["options", "button"]) },
  messages: [Message.FocusUpdated],
  execute: ({ target }) =>
    focus(
      target === "options"
        ? `#${filterOptionsId} input:checked`
        : `#${Popover.buttonId(closedFilterMenu.filterPopover.id)}`,
      { preventScroll: target === "button" },
    ).pipe(Effect.ignore, Effect.as(Message.FocusUpdated())),
});
const failureMessages = {
  Load: "Could not load files. Try again.",
  Upload: "Could not upload the file. Try again.",
  Rename: "Could not rename the file. Try again.",
  Tags: "Could not save the file tags. Try again.",
  CreateDocument: "Could not create the document. Try again.",
  AddDraftTag: "Could not create the tag. Try again.",
  ReadDocument: "Could not load the document. Try again.",
  SaveDocument: "Could not save the document. Your edits are still here.",
  Delete: "Could not delete the file. Try again.",
};

const denied = (response: Response) =>
  response.status === 401 || response.status === 403;

const LookupDocument = Command.define("LookupFileDocument", {
  args: { session: Session, request: ItemId, ...DocumentRevision.fields },
  messages: [Message.LookedUpDocument],
  execute: ({ session, request, id, revision }) =>
    Effect.tryPromise(() =>
      sessionSignal(session).aborted
        ? Promise.resolve(null)
        : readCachedDocument(session.accountId, id, revision),
    ).pipe(
      Effect.timeoutOrElse({
        duration: "1 second",
        orElse: () => Effect.succeed(null),
      }),
      Effect.orElseSucceed(() => null),
      Effect.map((markdown) =>
        Message.LookedUpDocument({
          request,
          markdown: sessionSignal(session).aborted ? null : markdown,
        }),
      ),
    ),
});

const Request = Command.define("RequestFiles", {
  args: { session: Session, request: ItemId, operation: Operation },
  messages: [
    Message.Loaded,
    Message.DocumentLoaded,
    Message.DraftTagAdded,
    Message.DocumentSaved,
    Message.Deleted,
    Message.DeleteConflict,
    Message.Uploaded,
    Message.Renamed,
    Message.SavedTags,
    Message.Failed,
    Message.SessionExpired,
  ],
  execute: ({ session, request, operation }) =>
    Effect.tryPromise(async (commandSignal) => {
      const signal = AbortSignal.any([sessionSignal(session), commandSignal]);
      const send = (path: string, init?: RequestInit) => {
        sessionSignal(session).throwIfAborted();
        const headers = new Headers(init?.headers);
        headers.set(filesAccountHeader, session.accountId);
        return fetch(path, { ...init, headers, signal, cache: "no-store" });
      };
      const expired = Message.SessionExpired({ request });
      const failed = (error: string) => Message.Failed({ request, error });
      switch (operation._tag) {
        case "Load": {
          const response = await send(filesApi);
          if (denied(response)) return expired;
          if (!response.ok) return failed("Could not load files. Try again.");
          const index = Schema.decodeUnknownSync(FileIndex)(
            await response.json(),
          );
          return Message.Loaded({ request, index });
        }
        case "CreateDocument":
        case "ReadDocument": {
          const response =
            operation._tag === "CreateDocument"
              ? await send(fileDocumentsApi, writeJson("POST", operation.input))
              : await send(fileDocumentApi(operation.id));
          if (denied(response)) return expired;
          if (!response.ok) return failed(failureMessages[operation._tag]);
          return Message.DocumentLoaded({
            request,
            document: Schema.decodeUnknownSync(FileDocument)(
              await response.json(),
            ),
          });
        }
        case "AddDraftTag": {
          const response = await send(
            tagsApi,
            writeJson("POST", { name: operation.name }),
          );
          if (denied(response)) return expired;
          if (!response.ok) return failed(failureMessages.AddDraftTag);
          return Message.DraftTagAdded({
            request,
            tag: Schema.decodeUnknownSync(Tag)(await response.json()),
          });
        }
        case "SaveDocument": {
          const response = await send(
            fileDocumentApi(operation.id),
            writeJson("PUT", operation.input),
          );
          if (denied(response)) return expired;
          if (response.status === 404)
            return failed(
              "This document is unavailable. Your edits are still here.",
            );
          if (response.status === 422)
            return failed(
              "An image is unavailable. Remove it and insert it again, then retry the save.",
            );
          const conflict = response.status === 409;
          if (!response.ok && !conflict)
            return failed(failureMessages.SaveDocument);
          return Message.DocumentSaved({
            request,
            conflict,
            document: Schema.decodeUnknownSync(FileDocument)(
              await response.json(),
            ),
          });
        }
        case "Delete": {
          const response = await send(
            fileApi(operation.id),
            writeJson("DELETE", operation.input),
          );
          if (denied(response)) return expired;
          if (response.status === 409)
            return Message.DeleteConflict({
              request,
              file: Schema.decodeUnknownSync(StoredFile)(await response.json()),
            });
          if (!response.ok && response.status !== 404)
            return failed(failureMessages.Delete);
          return Message.Deleted({ request, id: operation.id });
        }
        case "Upload": {
          const input = document.getElementById(createUploadInputId);
          const file =
            input instanceof HTMLInputElement ? input.files?.[0] : undefined;
          if (input instanceof HTMLInputElement) input.value = "";
          if (!file) return failed("Choose a file to upload.");
          if (file.size > fileUploadLimit)
            return failed("Choose a file up to 16 MiB.");
          if (!Schema.is(FileName)(file.name))
            return failed("The filename is invalid.");
          const response = await send(filesApi, {
            method: "POST",
            headers: {
              "content-type": file.type || "application/octet-stream",
              [fileNameHeader]: encodeURIComponent(file.name),
              "x-effect-auth-csrf": "1",
            },
            body: file,
          });
          if (denied(response)) return expired;
          if (!response.ok)
            return failed("Could not upload the file. Try again.");
          return Message.Uploaded({
            request,
            file: Schema.decodeUnknownSync(StoredFile)(await response.json()),
          });
        }
        case "Rename": {
          const response = await send(
            fileNameApi(operation.id),
            writeJson("PUT", operation.input),
          );
          if (denied(response)) return expired;
          if (response.status === 404)
            return failed("This file is unavailable.");
          const conflict = response.status === 409;
          if (!response.ok && !conflict) return failed(failureMessages.Rename);
          return Message.Renamed({
            request,
            conflict,
            file: Schema.decodeUnknownSync(StoredFile)(await response.json()),
          });
        }
        case "Tags": {
          let tag: Tag | null = null;
          if (operation.newTagName) {
            const response = await send(
              tagsApi,
              writeJson("POST", { name: operation.newTagName }),
            );
            if (denied(response)) return expired;
            if (!response.ok)
              return failed("Could not create the tag. Try again.");
            tag = Schema.decodeUnknownSync(Tag)(await response.json());
          }
          const tagIds = tag
            ? [...new Set([...operation.tagIds, tag.id])]
            : operation.tagIds;
          const response = await send(
            fileApi(operation.id),
            writeJson("PUT", {
              revision: operation.revision,
              tagIds,
            }),
          );
          if (denied(response)) return expired;
          const conflict = response.status === 409;
          if (!response.ok && !conflict)
            return failed("Could not save the file tags. Try again.");
          return Message.SavedTags({
            request,
            tag,
            conflict,
            file: Schema.decodeUnknownSync(StoredFile)(await response.json()),
          });
        }
      }
    }).pipe(
      Effect.catch(() =>
        Effect.succeed(
          Message.Failed({
            request,
            error: failureMessages[operation._tag],
          }),
        ),
      ),
    ),
});

const DebounceDocument = Command.define("DebounceFileDocument", {
  args: { id: ItemId, timer: ItemId },
  messages: [Message.DocumentDebounced],
  execute: (args) =>
    Effect.sleep(500).pipe(Effect.as(Message.DocumentDebounced(args))),
});

const UploadDocumentImage = Command.define("UploadFileDocumentImage", {
  args: { session: Session, documentId: ItemId, ...InlineImagePaste.fields },
  messages: [Message.FinishedDocumentImage],
  execute: ({ session, documentId, id, file }) => {
    const finish = (outcome: true | string, expired = false) =>
      Message.FinishedDocumentImage({
        sessionId: session.id,
        documentId,
        id,
        outcome,
        expired,
      });
    const failure = "Could not upload the image. Try inserting it again.";
    if (file.size === 0 || file.size > imageUploadLimit)
      return Effect.succeed(finish(invalidImage));
    return Effect.tryPromise(async (signal) => {
      const response = await fetch(fileImageApi(documentId, id), {
        method: "POST",
        cache: "no-store",
        signal: AbortSignal.any([sessionSignal(session), signal]),
        headers: {
          "x-effect-auth-csrf": "1",
          [filesAccountHeader]: session.accountId,
        },
        body: file,
      });
      if (response.ok) return finish(true);
      if (response.status === 413 || response.status === 415)
        return finish(invalidImage);
      return finish(failure, denied(response));
    }).pipe(Effect.orElseSucceed(() => finish(failure)));
  },
});

const CheckVersion = Command.define("CheckFileVersion", {
  args: { session: Session, check: ItemId, version: FileIndex.fields.version },
  messages: [Message.RefreshCompleted],
  execute: ({ session, check, version }) =>
    Effect.tryPromise((signal) =>
      checkIndex(
        filesApi,
        version,
        FileIndex,
        AbortSignal.any([sessionSignal(session), signal]),
        { [filesAccountHeader]: session.accountId },
      ),
    ).pipe(
      Effect.map((result) => Message.RefreshCompleted({ check, result })),
      Effect.orElseSucceed(() =>
        Message.RefreshCompleted({ check, result: "unchanged" }),
      ),
    ),
});

const CacheDocument = Command.define("CacheFileDocument", {
  args: {
    session: Session,
    document: FileDocument,
    version: FileIndex.fields.version,
  },
  messages: [Message.DocumentCacheUpdated],
  execute: ({ session, document, version }) =>
    Effect.tryPromise(() =>
      cacheDocument(
        session.accountId,
        document,
        version,
        () => !sessionSignal(session).aborted,
      ),
    ).pipe(Effect.ignore, Effect.as(Message.DocumentCacheUpdated())),
});

const RemoveCachedDocuments = Command.define("RemoveCachedFileDocuments", {
  args: {
    session: Session,
    ids: Schema.Array(ItemId),
    version: FileIndex.fields.version,
  },
  messages: [Message.DocumentCacheUpdated],
  execute: ({ session, ids, version }) =>
    Effect.tryPromise(() =>
      removeCachedDocuments(
        session.accountId,
        ids,
        version,
        () => !sessionSignal(session).aborted,
      ),
    ).pipe(Effect.ignore, Effect.as(Message.DocumentCacheUpdated())),
});

const RemoveCachedImagePreview = Command.define("RemoveCachedImagePreview", {
  args: { session: Session, id: ItemId },
  messages: [Message.ImagePreviewRemoved],
  execute: ({ session, id }) =>
    Effect.tryPromise(() =>
      removeCachedImagePreview(
        session.accountId,
        id,
        () => !sessionSignal(session).aborted,
      ),
    ).pipe(Effect.ignore, Effect.as(Message.ImagePreviewRemoved())),
});

export const selectedFile = (model: Model) =>
  model.index?.files.find(({ id }) => id === model.selectedId) ?? null;

export const fileType = (file: StoredFile) => {
  if (file.authored) return "document";
  const type = file.previewType ?? file.mediaType;
  if (type === "application/pdf") return "pdf";
  if (type.startsWith("image/")) return "image";
  if (type.startsWith("audio/")) return "audio";
  if (type.startsWith("video/")) return "video";
  if (
    type === "text/markdown" ||
    type === "text/x-markdown" ||
    type === "application/rtf" ||
    type === "application/msword" ||
    type === "application/vnd.ms-excel" ||
    type === "application/vnd.ms-powerpoint" ||
    type.startsWith("application/vnd.openxmlformats-officedocument.") ||
    type.startsWith("application/vnd.oasis.opendocument.")
  )
    return "document";
  if (type.startsWith("text/")) return "text";
  if (
    /^application\/(?:zip|gzip|x-7z-compressed|x-rar-compressed|vnd\.rar|x-tar)$/u.test(
      type,
    )
  )
    return "archive";
  return "other";
};

export const matchesFileCategory = (
  file: StoredFile,
  category: FileCategory,
) => {
  if (category === "all") return true;
  const type = fileType(file);
  return category === "image"
    ? type === "image"
    : type === "document" || type === "pdf" || type === "text";
};

export const matchesFileFilter = (
  file: StoredFile,
  { category, tagFilter }: Pick<Model, "category" | "tagFilter">,
) =>
  matchesFileCategory(file, category) &&
  (tagFilter === null || file.tagIds.includes(tagFilter));

const openFile = (file: StoredFile, category: FileCategory) =>
  OutMessage.OpenFile({
    id: file.id,
    category: matchesFileCategory(file, category) ? category : "all",
  });

export const toCategorySheetMessage = (message: typeof Sheet.Message.Type) =>
  Message.GotCategorySheetMessage({ message });

export const closeCategorySheet = () =>
  toCategorySheetMessage(Sheet.Message.RequestedClose());

const foldCategorySheet = Update.foldChild({
  update: Sheet.update,
  read: (model: Model) => Option.some(model.categorySheet),
  write: (model, categorySheet) => ({ ...model, categorySheet }),
  toParentMessage: toCategorySheetMessage,
  foldOutMessage: () => (model) => ({ model }),
});

export const toActionMenuMessage = (message: ItemActionMenu.Message) =>
  Message.GotActionMenu({ message });

const foldActionMenu = Update.foldChild({
  update: fileActionMenu.update,
  read: (model: Model) => Option.some(model.actions),
  write: (model, actions) => ({ ...model, actions }),
  toParentMessage: toActionMenuMessage,
  foldOutMessage:
    ({ key, action }): Update.Step<Model, Message> =>
    (model) => {
      const file = model.index?.files.find(({ id }) => id === key);
      if (
        !file ||
        !matchesFileFilter(file, model) ||
        (file.authored && action === "download")
      )
        return { model };
      return {
        model,
        commands: [
          action === "open"
            ? OpenFileRow({ id: file.id })
            : DownloadFileRow({ id: file.id, name: file.name }),
        ],
      };
    },
});

const start = (model: Model, operation: Operation) => {
  if (model.request || !model.session) return { model };
  const id = crypto.randomUUID();
  return {
    model: {
      ...model,
      request: { id, operation },
      // Discard a snapshot taken before this operation and check again afterward.
      refreshRequest: null,
      refreshPending: model.refreshPending || model.refreshRequest !== null,
      error: null,
    },
    commands: [
      operation._tag === "ReadDocument"
        ? LookupDocument({
            session: model.session,
            request: id,
            id: operation.id,
            revision: operation.revision,
          })
        : Request({ session: model.session, request: id, operation }),
    ],
  };
};

export const writingCreation = (model: Model) =>
  model.request?.operation._tag === "CreateDocument" ||
  model.request?.operation._tag === "AddDraftTag";

const tagTarget = (model: Model, id: string) =>
  model.creation
    ? model.creation.id === id
      ? model.creation
      : null
    : model.selectedId === id
      ? selectedFile(model)
      : null;

const updateTagPopover = (
  model: Model,
  id: string,
  message: typeof Popover.Message.Type,
): Update.Return<Model, Message> => {
  if (!tagTarget(model, id) || !model.index) return { model };
  const key = tagPickerId(id);
  const picker = model.tagPicker?.popover.id === key ? model.tagPicker : null;
  const previous = picker?.popover ?? Popover.init({ id: key });
  const result = Popover.update(previous, message);
  if (!picker && !result.model.isOpen) return { model };
  return {
    model: {
      ...model,
      tagPicker: {
        popover: result.model,
        search:
          previous.isOpen && picker
            ? picker.search
            : MultiCombobox.init(`${key}-search`),
      },
    },
    commands: Command.mapMessages(result.commands ?? [], (message) =>
      Message.GotTagPopoverMessage({ id, message }),
    ),
  };
};

const toggleTags = (tagIds: readonly string[], value: string) =>
  value === clearTagChoice
    ? []
    : tagIds.includes(value)
      ? tagIds.filter((id) => id !== value)
      : [...tagIds, value];

const updateTagSearch = (
  model: Model,
  id: string,
  message: typeof MultiCombobox.Message.Type,
): Update.Return<Model, Message> => {
  const picker = model.tagPicker;
  const target = tagTarget(model, id);
  if (
    !target ||
    !picker?.popover.isOpen ||
    picker.popover.id !== tagPickerId(id)
  )
    return { model };
  const result = MultiCombobox.update(picker.search, message);
  const next = { ...model, tagPicker: { ...picker, search: result.model } };
  const selection = result.outMessage;
  if (selection?._tag !== "Selected")
    return {
      model: next,
      commands: Command.mapMessages(result.commands ?? [], (message) =>
        Message.GotTagSearchMessage({ id, message }),
      ),
    };
  if (model.request) return { model: next };
  const { value } = selection;
  const { tagIds } = target;
  const { choices } = tagChoices(
    picker.search.inputValue,
    tagIds,
    model.index?.tags ?? [],
  );
  if (
    value !== clearTagChoice &&
    !choices.some((choice) => choice.id === value && !choice.disabled)
  )
    return { model: next };
  const name = value.startsWith(createTagPrefix)
    ? value.slice(createTagPrefix.length)
    : null;
  const reset = {
    ...next,
    tagPicker: {
      ...picker,
      search: {
        ...result.model,
        inputValue: name ? "" : picker.search.inputValue,
        maybeActiveItemIndex: Option.none(),
      },
    },
  };
  if (model.creation)
    return name
      ? start(reset, { _tag: "AddDraftTag", id, name })
      : {
          model: {
            ...reset,
            creation: {
              ...model.creation,
              tagIds: toggleTags(tagIds, value),
              error: null,
            },
          },
        };
  if (!("revision" in target)) return { model: next };
  return start(reset, {
    _tag: "Tags",
    id,
    revision: target.revision,
    tagIds: name ? tagIds : toggleTags(tagIds, value),
    ...(name ? { newTagName: name } : {}),
  });
};

export const toFilterPopoverMessage = (message: typeof Popover.Message.Type) =>
  Message.GotFilterPopoverMessage({ message });

const foldFilterPopover = Update.foldChild({
  update: Popover.update,
  read: (model: Model) => Option.some(model.filterPopover),
  write: (model, filterPopover) => ({ ...model, filterPopover }),
  toParentMessage: toFilterPopoverMessage,
  foldOutMessage: (out) => (model) => ({
    model: out._tag === "Closed" ? { ...model, tagOptionsOpen: false } : model,
  }),
});

export const toDeleteDialogMessage = (message: typeof Dialog.Message.Type) =>
  Message.GotDeleteDialogMessage({ message });

const foldDeleteDialog = Update.foldChild({
  update: Dialog.update,
  read: (model: Model) => Option.some(model.deleteDialog),
  write: (model, deleteDialog) => ({ ...model, deleteDialog }),
  toParentMessage: toDeleteDialogMessage,
  foldOutMessage: () => (model) => ({ model }),
});

const withDocument = (model: Model, id: string, draft: Edits.Draft): Model => ({
  ...model,
  documents: { ...model.documents, [id]: draft },
});

const replaceFile = (model: Model, file: StoredFile): Model => ({
  ...model,
  index: model.index && {
    ...model.index,
    files: model.index.files.some(({ id }) => id === file.id)
      ? model.index.files.map((entry) => (entry.id === file.id ? file : entry))
      : [file, ...model.index.files],
  },
});

const withTag = (model: Model, tag: Tag | null): Model =>
  tag && model.index && !model.index.tags.some(({ id }) => id === tag.id)
    ? { ...model, index: { ...model.index, tags: [...model.index.tags, tag] } }
    : model;

const retainsDraft = (draft: Edits.Draft) =>
  Edits.changed(draft) ||
  Edits.uploading(draft) ||
  draft.error ||
  draft.latest ||
  draft.timer;

const applyIndex = (model: Model, index: typeof FileIndex.Type): Model => {
  if (model.index && index.version < model.index.version) return model;
  const files = new Map(index.files.map((file) => [file.id, file]));
  const pending = model.request?.operation;
  const failed = model.documentLoadFailed;
  const revisionFailed =
    failed && files.get(failed.id)?.revision === failed.revision;
  const documents = Object.fromEntries(
    Object.entries(model.documents).filter(
      ([id, draft]) =>
        retainsDraft(draft) ||
        (pending?._tag === "SaveDocument" &&
          pending.id === id &&
          files.has(id)) ||
        files.get(id)?.revision === draft.saved.file.revision,
    ),
  );
  return {
    ...model,
    index,
    documents,
    documentLoadFailed: revisionFailed ? failed : null,
    error: failed && !revisionFailed ? null : model.error,
    creation: model.creation && {
      ...model.creation,
      tagIds: model.creation.tagIds.filter((tagId) =>
        index.tags.some(({ id }) => id === tagId),
      ),
    },
    tagFilter: index.tags.some(({ id }) => id === model.tagFilter)
      ? model.tagFilter
      : null,
  };
};

const isCurrentImagePreview = (
  model: Model,
  {
    id,
    revision,
    sessionId,
  }: { id: string; revision: string; sessionId: string },
) =>
  model.session?.id === sessionId &&
  !sessionSignal(model.session).aborted &&
  model.selectedId === id &&
  selectedFile(model)?.revision === revision;

const cacheConfirmedDocument = (model: Model, document: FileDocument) =>
  model.session && model.index
    ? [
        CacheDocument({
          session: model.session,
          document,
          version: model.index.version,
        }),
      ]
    : [];

const openDocument = (model: Model, document: FileDocument) => {
  const draft = model.documents[document.file.id];
  return withDocument(
    { ...model, request: null },
    document.file.id,
    draft && retainsDraft(draft) ? draft : Edits.init(document),
  );
};

const withLayout = (model: Model, layout: Model["layout"]): Model => {
  const next = { ...model, layout };
  return isListVisible(model) && !isListVisible(next)
    ? { ...next, ...closedFilterMenu, actions: closedActions }
    : next;
};

const transition = (
  model: Model,
  message: Message,
): Update.ReturnWithOutMessage<Model, Message, OutMessage> => {
  if ("request" in message && message.request !== model.request?.id)
    return { model };
  return Message.match<Update.ReturnWithOutMessage<Model, Message, OutMessage>>(
    message,
    {
      ChangedLayoutWidth: ({ wide }) => ({
        model:
          model.layout.wide === wide
            ? model
            : withLayout(model, { ...model.layout, wide }),
      }),
      ToggledSplitView: () => {
        if (!model.layout.wide) return { model };
        const split = !model.layout.split;
        return {
          model: withLayout(model, { ...model.layout, split }),
          commands: [SaveWorkspaceSplitView({ key: splitViewKey, split })],
          ...(!split && model.selectedId
            ? { outMessage: OutMessage.OpenList({ mode: "push" }) }
            : {}),
        };
      },
      FinishedSavingSplitView: () => ({ model }),
      DocumentCacheUpdated: () => ({ model }),
      Left: () => ({
        model: {
          ...model,
          selectedId: null,
          documentLoadFailed: null,
        },
      }),
      Opened: ({ id, category, refresh }) => {
        const current =
          refresh || id !== model.selectedId || category !== model.category
            ? {
                ...model,
                category,
                ...closedFilterMenu,
                actions: closedActions,
                rename: null,
              }
            : model;
        const next =
          id === current.selectedId
            ? current
            : {
                ...current,
                selectedId: id,
                tagPicker: null,
                previewFailed: false,
                editingRawMarkdown: false,
                documentLoadFailed: null,
              };
        return {
          model: next,
          ...(id === null && model.selectedId && !selectedFile(model)
            ? { commands: [FocusFileHeader()] }
            : {}),
        };
      },
      Retried: () => {
        if (model.documentLoadFailed)
          return { model: { ...model, documentLoadFailed: null, error: null } };
        const result = start(model, { _tag: "Load" });
        return result.commands
          ? { ...result, commands: [FocusFileHeader(), ...result.commands] }
          : result;
      },
      GotCategorySheetMessage: ({ message }) =>
        foldCategorySheet(model, message),
      ReplicaChanged: ({ index }) => {
        if (model.index && index.version <= model.index.version)
          return { model };
        const operation = model.request?.operation._tag;
        // A write response updates the view immediately. Follow it with an
        // authoritative version check if a snapshot arrived during the write.
        if (
          model.index &&
          operation &&
          operation !== "Load" &&
          operation !== "ReadDocument" &&
          operation !== "SaveDocument"
        )
          return { model: { ...model, refreshPending: true } };
        return {
          model: applyIndex(
            model.index ? model : { ...model, error: null },
            index,
          ),
        };
      },
      ReplicaUnavailable: () => ({
        model: model.index
          ? model
          : { ...model, error: "Could not load files. Try again." },
      }),
      ReplicaDenied: () => ({
        model: initial,
        outMessage: OutMessage.SessionExpired(),
      }),
      RefreshRequested: () => ({
        model:
          model.index || model.request?.operation._tag === "Load"
            ? { ...model, refreshPending: true }
            : model,
      }),
      RefreshCompleted: ({ check, result }) => {
        if (check !== model.refreshRequest) return { model };
        const next = { ...model, refreshRequest: null };
        if (result === "expired")
          return { model: next, outMessage: OutMessage.SessionExpired() };
        return {
          model: result === "unchanged" ? next : applyIndex(next, result),
        };
      },
      FocusUpdated: () => ({ model }),
      GotActionMenu: ({ message }) => foldActionMenu(model, message),
      Unmounted: () => ({ model: { ...model, actions: closedActions } }),
      ActivatedFileAction: () => ({ model }),
      PickedFile: ({ selected }) =>
        selected ? start(model, { _tag: "Upload" }) : { model },
      GotFilterPopoverMessage: ({ message }) =>
        foldFilterPopover(model, message),
      OpenedTagFilterOptions: ({ focusOptions }) => {
        if (!model.filterPopover.isOpen) return { model };
        return {
          model: { ...model, tagOptionsOpen: true },
          ...(focusOptions
            ? { commands: [FocusTagFilter({ target: "options" })] }
            : {}),
        };
      },
      ClosedTagFilterOptions: () => ({
        model: { ...model, tagOptionsOpen: false },
      }),
      SelectedTagFilter: ({ value }) => ({
        model: { ...model, tagFilter: value },
      }),
      ClearedTagFilter: () => {
        const cleared = { ...model, tagFilter: null };
        return model.filterPopover.isOpen
          ? foldFilterPopover(cleared, Popover.Message.RequestedClose())
          : {
              model: cleared,
              commands: [FocusTagFilter({ target: "button" })],
            };
      },
      GotTagPopoverMessage: ({ id, message }) =>
        updateTagPopover(model, id, message),
      GotTagSearchMessage: ({ id, message }) =>
        updateTagSearch(model, id, message),
      PreviewReady: ({ id }) => ({
        model:
          id === model.selectedId ? { ...model, previewFailed: false } : model,
      }),
      PreviewFailed: ({ id }) => ({
        model:
          id === model.selectedId ? { ...model, previewFailed: true } : model,
      }),
      ImagePreviewFailed: (preview) => ({
        model: isCurrentImagePreview(model, preview)
          ? { ...model, previewFailed: true }
          : model,
      }),
      ImagePreviewDenied: (preview) =>
        isCurrentImagePreview(model, preview)
          ? { model, outMessage: OutMessage.SessionExpired() }
          : { model },
      ImagePreviewRemoved: () => ({ model }),
      Loaded: ({ index }) => ({
        model: applyIndex({ ...model, request: null }, index),
      }),
      OpenedCreate: () => {
        if (model.creation || model.deletion) return { model };
        const next = {
          ...model,
          tagPicker: null,
          refreshPending: model.refreshPending || model.index !== null,
          creation: {
            id: crypto.randomUUID(),
            title: "",
            markdown: "",
            tagIds: [],
            error: null,
          },
        };
        return model.index ? { model: next } : start(next, { _tag: "Load" });
      },
      ClosedCreate: () => ({
        model:
          model.creation && !writingCreation(model)
            ? { ...model, creation: null, tagPicker: null }
            : model,
      }),
      DismissedCreate: () =>
        model.creation && model.tagPicker?.popover.isOpen
          ? updateTagPopover(
              model,
              model.creation.id,
              Popover.Message.RequestedClose(),
            )
          : transition(model, Message.ClosedCreate()),
      EditedCreation: ({ field, value }) => ({
        model:
          model.creation && model.request?.operation._tag !== "CreateDocument"
            ? {
                ...model,
                creation: { ...model.creation, [field]: value, error: null },
              }
            : model,
      }),
      CreatedDocument: () => {
        const { creation, index, request } = model;
        if (!creation || !index || request) return { model };
        const { id, tagIds, markdown } = creation;
        const title = creation.title.trim();
        if (
          !Schema.is(DocumentTitle)(title) ||
          !Schema.is(DocumentMarkdown)(markdown)
        )
          return { model };
        return start(
          { ...model, creation: { ...creation, error: null }, tagPicker: null },
          {
            _tag: "CreateDocument",
            input: { id, title, markdown, tagIds },
          },
        );
      },
      DraftTagAdded: ({ tag }) => {
        const { creation } = model;
        const operation = model.request?.operation;
        const next = withTag({ ...model, request: null }, tag);
        if (
          !creation ||
          operation?._tag !== "AddDraftTag" ||
          operation.id !== creation.id
        )
          return { model: next };
        return {
          model: {
            ...next,
            creation: {
              ...creation,
              tagIds: creation.tagIds.includes(tag.id)
                ? creation.tagIds
                : [...creation.tagIds, tag.id],
              error: null,
            },
          },
        };
      },
      LookedUpDocument: ({ request, markdown }) => {
        const operation = model.request?.operation;
        const file = selectedFile(model);
        if (!model.session || operation?._tag !== "ReadDocument" || !file)
          return { model };
        return markdown === null
          ? {
              model,
              commands: [
                Request({ session: model.session, request, operation }),
              ],
            }
          : { model: openDocument(model, { file, markdown }) };
      },
      DocumentLoaded: ({ request, document }) => {
        const operation = model.request?.operation;
        const { file } = document;
        if (operation?._tag === "ReadDocument") {
          const metadata = selectedFile(model);
          const failed = () =>
            transition(
              model,
              Message.Failed({ request, error: failureMessages.ReadDocument }),
            );
          if (file.id !== operation.id || !file.authored || !metadata)
            return failed();
          const commands = cacheConfirmedDocument(model, document);
          if (metadata.revision !== file.revision) {
            const result = failed();
            return {
              ...result,
              model: { ...result.model, refreshPending: true },
              commands,
            };
          }
          return {
            model: openDocument(model, { ...document, file: metadata }),
            commands,
          };
        }
        if (
          operation?._tag !== "CreateDocument" ||
          operation.input.id !== file.id ||
          !file.authored
        )
          return {
            model: {
              ...model,
              request: null,
              error: failureMessages.CreateDocument,
            },
          };
        const next = openDocument(replaceFile(model, file), document);
        return {
          model: {
            ...next,
            creation: null,
            tagPicker: null,
            tagFilter: null,
          },
          commands: cacheConfirmedDocument(model, document),
          outMessage: openFile(file, model.category),
        };
      },
      ToggledRawMarkdown: ({ id }) => {
        const draft = model.documents[id];
        // Keep the rich editor mounted while it settles a pasted image.
        return id === model.selectedId && draft && !Edits.uploading(draft)
          ? {
              model: {
                ...model,
                editingRawMarkdown: !model.editingRawMarkdown,
              },
            }
          : { model };
      },
      EditedDocument: ({ id, field, value }) => {
        const draft = model.documents[id];
        if (!draft || draft[field] === value) return { model };
        const timer = crypto.randomUUID();
        return {
          model: withDocument(model, id, {
            ...draft,
            [field]: value,
            timer,
            queued: false,
          }),
          commands: [DebounceDocument({ id, timer })],
        };
      },
      BlurredDocument: ({ id }) => {
        const draft = model.documents[id];
        return draft && Edits.changed(draft)
          ? {
              model: withDocument(model, id, {
                ...draft,
                timer: null,
                queued: true,
              }),
            }
          : { model };
      },
      DocumentDebounced: ({ id, timer }) => {
        const draft = model.documents[id];
        return draft?.timer === timer
          ? {
              model: withDocument(model, id, {
                ...draft,
                timer: null,
                queued: true,
              }),
            }
          : { model };
      },
      DocumentSaved: ({ document, conflict }) => {
        const operation = model.request?.operation;
        const { file } = document;
        const draft = model.documents[file.id];
        const current = model.index?.files.find(({ id }) => id === file.id);
        const next = { ...model, request: null };
        if (
          operation?._tag !== "SaveDocument" ||
          operation.id !== file.id ||
          !current
        )
          return { model: next };
        const matchesIndex =
          current.revision === operation.input.revision ||
          current.revision === file.revision;
        const confirmed = matchesIndex ? replaceFile(next, file) : next;
        return {
          model: !draft
            ? confirmed
            : withDocument(
                confirmed,
                file.id,
                conflict
                  ? { ...draft, latest: document }
                  : Edits.acceptSave(draft, document),
              ),
          commands:
            !conflict && matchesIndex
              ? cacheConfirmedDocument(model, document)
              : [],
        };
      },
      RetriedDocument: ({ id }) => {
        const draft = model.documents[id];
        return draft
          ? { model: withDocument(model, id, Edits.retry(draft)) }
          : { model };
      },
      DiscardedDocumentEdits: ({ id }) => {
        const latest = model.documents[id]?.latest;
        return latest
          ? { model: withDocument(model, id, Edits.init(latest)) }
          : { model };
      },
      PickedDocumentImage: ({ documentId, id, file }) => {
        const draft = model.documents[documentId];
        if (!draft || !model.session) return { model };
        return {
          model: withDocument(model, documentId, {
            ...draft,
            uploads: { ...draft.uploads, [id]: file },
          }),
          commands: [
            UploadDocumentImage({
              session: model.session,
              documentId,
              id,
              file,
            }),
          ],
        };
      },
      FinishedDocumentImage: ({
        sessionId,
        documentId,
        id,
        outcome,
        expired,
      }) => {
        if (sessionId !== model.session?.id) return { model };
        const draft = model.documents[documentId];
        return {
          model:
            draft && draft.uploads[id] instanceof File
              ? withDocument(model, documentId, {
                  ...draft,
                  uploads: { ...draft.uploads, [id]: outcome },
                })
              : model,
          ...(expired ? { outMessage: OutMessage.SessionExpired() } : {}),
        };
      },
      RequestedDelete: () => {
        const file = selectedFile(model);
        if (!file || model.request || model.deletion) return { model };
        const { id, revision, name } = file;
        return foldDeleteDialog(
          {
            ...model,
            deletion: { id, revision, name, completed: false, error: null },
          },
          Dialog.Message.RequestedOpen(),
        );
      },
      ConfirmedDelete: () => {
        const { deletion } = model;
        if (
          !deletion ||
          model.request ||
          selectedFile(model)?.revision !== deletion.revision
        )
          return { model };
        return start(
          { ...model, deletion: { ...deletion, error: null } },
          {
            _tag: "Delete",
            id: deletion.id,
            input: { revision: deletion.revision },
          },
        );
      },
      GotDeleteDialogMessage: ({ message }) => {
        if (
          message._tag === "RequestedClose" &&
          model.request?.operation._tag === "Delete"
        )
          return { model };
        const result = foldDeleteDialog(model, message);
        if (message._tag === "Unmounted" || message._tag === "FailedShowDialog")
          return { ...result, model: { ...result.model, deletion: null } };
        if (
          message._tag !== "CompletedCloseDialog" ||
          result.model.deleteDialog.isOpen
        )
          return result;
        const closed = {
          ...result,
          model: { ...result.model, deletion: null },
        };
        const { deletion } = model;
        if (!deletion || deletion.id !== model.selectedId) return closed;
        return deletion.completed
          ? {
              ...closed,
              outMessage: OutMessage.OpenList({ mode: "replace" }),
            }
          : {
              ...closed,
              commands: [...(closed.commands ?? []), FocusDeleteTrigger()],
            };
      },
      Deleted: ({ id }) => {
        const documents = { ...model.documents };
        delete documents[id];
        const next = {
          ...model,
          documents,
          index: model.index && {
            ...model.index,
            files: model.index.files.filter((file) => file.id !== id),
          },
          request: null,
          refreshPending: true,
        };
        const result: Update.ReturnWithOutMessage<Model, Message, OutMessage> =
          model.deletion?.id === id && model.deleteDialog.isOpen
            ? foldDeleteDialog(
                { ...next, deletion: { ...model.deletion, completed: true } },
                Dialog.Message.RequestedClose(),
              )
            : {
                model: next,
                ...(id === model.selectedId
                  ? { outMessage: OutMessage.OpenList({ mode: "replace" }) }
                  : {}),
              };
        const file = model.index?.files.find((file) => file.id === id);
        return model.session && Schema.is(ImagePreviewType)(file?.previewType)
          ? {
              ...result,
              commands: [
                ...(result.commands ?? []),
                RemoveCachedImagePreview({ session: model.session, id }),
              ],
            }
          : result;
      },
      DeleteConflict: ({ file }) => ({
        model: replaceFile(
          { ...model, request: null, refreshPending: true },
          file,
        ),
      }),
      Uploaded: ({ file }) => {
        const operation = model.request?.operation;
        if (operation?._tag !== "Upload") return { model };
        return {
          model: replaceFile(
            {
              ...model,
              request: null,
              tagFilter: null,
            },
            file,
          ),
          outMessage: openFile(file, model.category),
        };
      },
      OpenedRename: () => {
        const file = selectedFile(model);
        if (
          !file ||
          file.authored ||
          model.request ||
          model.deletion ||
          model.rename
        )
          return { model };
        const { id, revision, name } = file;
        return {
          model: { ...model, rename: { id, revision, name, error: null } },
        };
      },
      EditedRename: ({ name }) => {
        const { rename } = model;
        if (!rename || model.request?.operation._tag === "Rename")
          return { model };
        return {
          model: { ...model, rename: { ...rename, name, error: null } },
        };
      },
      SubmittedRename: () => {
        const { rename } = model;
        const file = selectedFile(model);
        if (
          !rename ||
          file?.id !== rename.id ||
          model.request ||
          model.deletion
        )
          return { model };
        const { id, revision, name } = rename;
        if (name === file.name)
          return {
            model: { ...model, rename: null },
            commands: [FocusRenameButton()],
          };
        const input = { revision, name };
        if (!Schema.is(FileRename)(input))
          return {
            model: {
              ...model,
              rename: {
                ...rename,
                error:
                  "Enter a valid filename without a forward slash or control characters.",
              },
            },
          };
        return start(
          { ...model, rename: { ...rename, error: null } },
          { _tag: "Rename", id, input },
        );
      },
      CanceledRename: () =>
        !model.rename || model.request?.operation._tag === "Rename"
          ? { model }
          : {
              model: { ...model, rename: null },
              commands: [FocusRenameButton()],
            },
      Renamed: ({ file, conflict }) => {
        const { rename } = model;
        const next = replaceFile(
          { ...model, request: null, refreshPending: true },
          file,
        );
        if (rename?.id !== file.id) return { model: next };
        if (conflict && file.name !== rename.name)
          return {
            model: {
              ...next,
              rename: {
                ...rename,
                revision: file.revision,
                error: `The current filename is “${file.name}”. Save again to use your name.`,
              },
            },
          };
        return {
          model: { ...next, rename: null },
          commands: [FocusRenameButton()],
        };
      },
      SavedTags: ({ file, tag, conflict }) => {
        const operation = model.request?.operation;
        const draft = model.documents[file.id];
        const next = replaceFile(
          withTag(
            {
              ...model,
              request: null,
              error: conflict
                ? "This file’s tags changed elsewhere. Try again."
                : null,
            },
            tag,
          ),
          file,
        );
        return {
          model:
            !conflict && draft && operation?._tag === "Tags"
              ? withDocument(
                  next,
                  file.id,
                  Edits.acceptTags(draft, operation.revision, file),
                )
              : next,
        };
      },
      Failed: ({ error }) => {
        const operation = model.request?.operation;
        const next = { ...model, request: null };
        if (operation?._tag === "Rename")
          return {
            model:
              model.rename?.id === operation.id
                ? { ...next, rename: { ...model.rename, error } }
                : next,
          };
        if (
          model.creation &&
          (operation?._tag === "CreateDocument" ||
            operation?._tag === "AddDraftTag")
        )
          return { model: { ...next, creation: { ...model.creation, error } } };
        if (operation?._tag === "SaveDocument") {
          const draft = model.documents[operation.id];
          if (draft)
            return {
              model: withDocument(next, operation.id, { ...draft, error }),
            };
        }
        if (operation?._tag === "Delete" && model.deletion)
          return { model: { ...next, deletion: { ...model.deletion, error } } };
        return {
          model: {
            ...next,
            error,
            ...(operation?._tag === "ReadDocument"
              ? {
                  documentLoadFailed: {
                    id: operation.id,
                    revision: operation.revision,
                  },
                }
              : {}),
          },
          ...(operation?._tag === "Upload"
            ? { outMessage: OutMessage.UploadFailed({ error }) }
            : {}),
        };
      },
      SessionExpired: () => ({
        model,
        outMessage: OutMessage.SessionExpired(),
      }),
    },
  );
};

export const documentLoadFailed = (model: Model, file: StoredFile) =>
  model.documentLoadFailed?.id === file.id &&
  model.documentLoadFailed.revision === file.revision;

export const update = (model: Model, message: Message) => {
  const step = transition(model, message);
  const previous = selectedFile(model);
  const current = selectedFile(step.model);
  const transitioned =
    step.model.previewFailed &&
    current &&
    Schema.is(ImagePreviewType)(current.previewType) &&
    current.revision !== previous?.revision
      ? { ...step, model: { ...step.model, previewFailed: false } }
      : step;
  const request = transitioned.model.request?.operation;
  const selected = selectedFile(transitioned.model);
  const transitionResult =
    request?._tag === "ReadDocument" &&
    (selected?.id !== request.id || selected.revision !== request.revision)
      ? { ...transitioned, model: { ...transitioned.model, request: null } }
      : transitioned;
  const { actions, index } = transitionResult.model;
  const key = actions.row?.key;
  const withActions =
    key &&
    !index?.files.some(
      (file) =>
        file.id === key && matchesFileFilter(file, transitionResult.model),
    )
      ? {
          ...transitionResult,
          model: { ...transitionResult.model, actions: closedActions },
        }
      : transitionResult;
  const { model: next } = withActions;
  const removed =
    next.index && model.index && next.index !== model.index
      ? removedAuthoredFiles(model.index, next.index)
      : [];
  const result =
    next.session && next.index && removed.length > 0
      ? {
          ...withActions,
          commands: [
            ...(withActions.commands ?? []),
            RemoveCachedDocuments({
              session: next.session,
              ids: removed,
              version: next.index.version,
            }),
          ],
        }
      : withActions;
  if (!next.request && !next.deletion && !result.outMessage) {
    const file = selectedFile(next);
    if (file?.authored && !documentLoadFailed(next, file)) {
      const draft = next.documents[file.id];
      if (
        !draft ||
        (!retainsDraft(draft) && draft.saved.file.revision !== file.revision)
      ) {
        const read = start(next, {
          _tag: "ReadDocument",
          id: file.id,
          revision: file.revision,
        });
        return {
          ...read,
          commands: [...(result.commands ?? []), ...(read.commands ?? [])],
        };
      }
    }
    for (const [id, draft] of Object.entries(next.documents)) {
      if (
        !next.index?.files.some((file) => file.id === id) ||
        !draft.queued ||
        draft.error ||
        draft.latest ||
        Edits.uploading(draft) ||
        !Edits.changed(draft) ||
        !Schema.is(DocumentTitle)(draft.title.trim()) ||
        !Schema.is(DocumentMarkdown)(draft.markdown)
      )
        continue;
      const save = start(withDocument(next, id, { ...draft, queued: false }), {
        _tag: "SaveDocument",
        id,
        input: {
          revision: draft.saved.file.revision,
          title: draft.title.trim(),
          markdown: draft.markdown,
        },
      });
      return {
        ...save,
        commands: [...(result.commands ?? []), ...(save.commands ?? [])],
      };
    }
  }
  if (
    !next.session ||
    !next.refreshPending ||
    !next.index ||
    next.request ||
    next.refreshRequest ||
    result.outMessage?._tag === "SessionExpired"
  )
    return result;

  const check = crypto.randomUUID();
  return {
    ...result,
    model: { ...next, refreshRequest: check, refreshPending: false },
    commands: [
      ...(result.commands ?? []),
      CheckVersion({
        session: next.session,
        check,
        version: next.index.version,
      }),
    ],
  };
};
