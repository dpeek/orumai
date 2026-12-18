import {
  CreationBinding,
  checkUploadDestination,
  creationError,
  creationHeaders,
  creationRequestHeader,
} from "./creation-destination.ts";
import { checkReplicaAccess } from "./browser-replica-caches.ts";
import { Dialog, DropdownMenu, ItemActionMenu } from "@orumai/ui";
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
  filesAccountHeader,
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
import { matchesRelation, RelationMembers } from "./item-membership.ts";
import { readSessionChange } from "./browser-session-change.ts";
import * as CollectionView from "./collection-view.ts";
import {
  cacheDocument,
  readCachedDocument,
  removeCachedDocuments,
} from "./file-document-cache.ts";
import { removeCachedImagePreview } from "./file-image-preview-cache.ts";
import {
  fileColumns,
  type SavedViewDefinition,
} from "./saved-views-contract.ts";
import { compareItemTitles } from "./search-contract.ts";
import { compareBinary } from "./replica-records.ts";
import { fileSelectionHash } from "./collection-location.ts";
import { WorkspaceItemRef } from "./item-reference-contract.ts";
import * as Edits from "./file-document-edits.ts";
import { imageUploadLimit, invalidImage } from "./image-upload.ts";
import { InlineImagePaste } from "./markdown-editor-contract.ts";
import { clearTagChoice, createTagPrefix, tagChoices } from "./tag-picker.ts";
import { refreshItems } from "./item-replica.ts";
import { replicaScope, scopeRevoked } from "./replica-scope.ts";
import {
  ItemSource,
  editorHeaders,
  editorMediaUrl,
  filesVersionHeader,
  itemVersionOf,
  sameItemSource,
} from "./item-sync-contract.ts";
import {
  isWorkspaceSplit,
  readWorkspaceLayout,
  SaveWorkspaceSplitView,
  WorkspaceLayout,
  workspaceLayoutMessages,
  workspaceSourceLabel,
} from "./workspace.ts";

export const createUploadInputId = "create-file-upload";
export const fileDeleteDialogId = "file-delete-dialog";
export const fileDeleteButtonId = "file-delete-button";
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
  id: ItemId,
  query: Schema.String,
});
export const tagPickerId = (id: string) => `file-tags-${id}`;

const filterMenu = DropdownMenu.init({ id: "file-filters" });
const Operation = Schema.Union([
  Schema.TaggedStruct("CreateDocument", {
    input: FileDocumentCreate,
    destination: Schema.optionalKey(CreationBinding),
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
  Schema.TaggedStruct("Upload", {
    destination: Schema.optionalKey(CreationBinding),
    requestId: Schema.optionalKey(ItemId),
  }),
  Schema.TaggedStruct("Rename", { id: ItemId, input: FileRename }),
  Schema.TaggedStruct("Tags", {
    id: ItemId,
    revision: ItemId,
    tagIds: ItemTagIds,
    newTagName: Schema.optionalKey(TagName),
  }),
]);
type Operation = typeof Operation.Type;
export const Session = Schema.Struct({
  accountId: Schema.String,
  id: ItemId,
  source: Schema.optionalKey(ItemSource),
});
export const fileCacheScope = ({ accountId, source }: typeof Session.Type) =>
  source ? replicaScope(accountId, source) : accountId;
export const fileRequestHeaders = ({
  accountId,
  source,
}: typeof Session.Type) => ({
  [filesAccountHeader]: accountId,
  ...editorHeaders(source),
});
const DocumentRevision = Schema.Struct({ id: ItemId, revision: ItemId });

// Commands can outlive the Files model. The storage marker also fences
// commands in other tabs before the session change event reaches them.
let activeSession: {
  id: string;
  version: string | null;
  source?: ItemSource;
  lifetime: AbortController;
} | null = null;

export const sessionSignal = (session: typeof Session.Type) => {
  if (
    activeSession?.id !== session.id ||
    activeSession.version !== readSessionChange() ||
    (session.source &&
      scopeRevoked(replicaScope(session.accountId, session.source))) ||
    (!session.source &&
      activeSession.source &&
      scopeRevoked(replicaScope(session.accountId, activeSession.source)))
  )
    return AbortSignal.abort();
  return activeSession.lifetime.signal;
};

const FileFilterSource = Schema.Union([
  ItemSource,
  Schema.Struct({
    workspaceId: WorkspaceItemRef.fields.workspaceId,
    initial: Schema.Literal(false),
  }),
]);

export const Model = Schema.Struct({
  session: Schema.NullOr(Session),
  index: Schema.NullOr(FileIndex),
  layout: WorkspaceLayout,
  selectedId: Schema.NullOr(ItemId),
  category: FileCategory,
  tagFilter: Schema.NullOr(ItemId),
  tagSource: Schema.NullOr(FileFilterSource),
  relatedTo: Schema.NullOr(ItemId),
  relationSource: Schema.NullOr(FileFilterSource),
  relationMembers: Schema.NullOr(RelationMembers),
  actions: ItemActionMenu.Model,
  categorySheet: Dialog.Model,
  filterMenu: DropdownMenu.Model,
  collectionView: CollectionView.Model,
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
  deleteDialogOpen: Schema.Boolean,
  deletion: Schema.NullOr(
    Schema.Struct({
      id: ItemId,
      revision: ItemId,
      name: Schema.String,
      authored: Schema.Boolean,
      completed: Schema.Boolean,
      error: Schema.NullOr(Schema.String),
    }),
  ),
  request: Schema.NullOr(Schema.Struct({ id: ItemId, operation: Operation })),
  minimumVersion: Schema.Natural,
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
  tagSource: null,
  relatedTo: null,
  relationSource: null,
  relationMembers: null,
  actions: closedActions,
  categorySheet: Dialog.init({ id: "file-categories" }),
  filterMenu,
  collectionView: CollectionView.initial,
  tagPicker: null,
  creation: null,
  rename: null,
  previewFailed: false,
  documents: {},
  editingRawMarkdown: false,
  documentLoadFailed: null,
  deleteDialogOpen: false,
  deletion: null,
  request: null,
  minimumVersion: 0,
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

export const bindSource = (
  model: Model,
  accountId: string,
  source?: ItemSource,
): Model => {
  if (!source || sameItemSource(model.session?.source, source)) return model;
  const next = model.session && !model.session.source ? model : init(accountId);
  if (activeSession && next.session && activeSession.id === next.session.id) {
    activeSession.source = source;
    return { ...next, session: { ...next.session, source } };
  }
  return next;
};

export const isListVisible = (model: Model) =>
  model.selectedId === null || isWorkspaceSplit(model.layout);

const writeReceipt = { filesVersion: Schema.optionalKey(Schema.Natural) };
const receipt = (response: Response) => {
  const filesVersion = itemVersionOf(response, filesVersionHeader);
  return filesVersion === null ? {} : { filesVersion };
};
export const Message = defineMessageUnion({
  Left: {},
  DocumentCacheUpdated: {},
  Opened: {
    id: Schema.NullOr(ItemId),
    category: FileCategory,
    refresh: Schema.Boolean,
  },
  OpenedDetail: { id: ItemId },
  LeftDetail: {},
  ...workspaceLayoutMessages,
  ToggledSplitView: {},
  Retried: {},
  IndexChanged: { accountId: Schema.String, index: FileIndex },
  IndexUnavailable: { accountId: Schema.String },
  FocusUpdated: {},
  GotActionMenu: { message: ItemActionMenu.Message },
  Unmounted: {},
  ActivatedFileAction: {},
  PickedFile: { selected: Schema.Boolean },
  SubmittedUpload: { destination: CreationBinding, requestId: ItemId },
  GotCategorySheetMessage: { message: Dialog.Message },
  ChangedFilterMenu: { open: Schema.Boolean },
  GotCollectionView: { message: CollectionView.Message },
  SelectedTagFilter: {
    value: Schema.NullOr(ItemId),
    source: Schema.optionalKey(ItemSource),
  },
  SelectedRelation: {
    id: Schema.NullOr(ItemId),
    source: Schema.optionalKey(ItemSource),
  },
  ClearedTagFilter: {},
  ChangedTagPicker: { id: ItemId, open: Schema.Boolean },
  QueriedTagPicker: { id: ItemId, query: Schema.String },
  PickedTagOption: { id: ItemId, value: Schema.String },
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
  SubmittedToWorkspace: { destination: CreationBinding, tagIds: ItemTagIds },
  DraftTagAdded: { ...writeReceipt, request: ItemId, tag: Tag },
  LookedUpDocument: {
    request: ItemId,
    markdown: Schema.NullOr(DocumentMarkdown),
  },
  DocumentLoaded: { ...writeReceipt, request: ItemId, document: FileDocument },
  DocumentSaved: {
    ...writeReceipt,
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
  DismissedDeleteDialog: {},
  ClosedDeleteDialog: {},
  Deleted: { ...writeReceipt, request: ItemId, id: ItemId },
  DeleteConflict: { ...writeReceipt, request: ItemId, file: StoredFile },
  Uploaded: { ...writeReceipt, request: ItemId, file: StoredFile },
  OpenedRename: {},
  EditedRename: { name: Schema.String },
  SubmittedRename: {},
  CanceledRename: {},
  Renamed: {
    ...writeReceipt,
    request: ItemId,
    file: StoredFile,
    conflict: Schema.Boolean,
  },
  SavedTags: {
    ...writeReceipt,
    request: ItemId,
    file: StoredFile,
    tag: Schema.NullOr(Tag),
    conflict: Schema.Boolean,
  },
  Failed: { request: ItemId, error: Schema.String },
  SessionExpired: { request: ItemId },
});

export const FocusList = Command.define("FocusFileList", {
  args: WorkspaceItemRef.fields,
  messages: [Message.FocusUpdated],
  execute: (selection) => {
    const list = ".files-workspace .file-list:not([inert])";
    return focus(`${list} a[href$="${fileSelectionHash(selection)}"]`, {
      preventScroll: true,
    }).pipe(
      Effect.catch(() => focus(list, { preventScroll: true })),
      Effect.ignore,
      Effect.as(Message.FocusUpdated()),
    );
  },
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
  args: { id: ItemId, name: FileName, source: Schema.optionalKey(ItemSource) },
  messages: [Message.ActivatedFileAction],
  execute: ({ id, name, source }) =>
    Effect.sync(() => {
      const link = document.createElement("a");
      link.href = editorMediaUrl(fileContentApi(id, "download"), source);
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
const FocusRenameButton = Command.define("FocusRenameFileButton", {
  messages: [Message.FocusUpdated],
  execute: focus(`#${renameFileButtonId}`, { preventScroll: true }).pipe(
    Effect.ignore,
    Effect.as(Message.FocusUpdated()),
  ),
});
const FocusTagFilter = Command.define("FocusFileTagFilter", {
  messages: [Message.FocusUpdated],
  execute: focus(`#${DropdownMenu.buttonId(filterMenu.id)}`, {
    preventScroll: true,
  }).pipe(Effect.ignore, Effect.as(Message.FocusUpdated())),
});
const failureMessages = {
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
        : readCachedDocument(fileCacheScope(session), id, revision),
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
      const destination =
        operation._tag === "CreateDocument" || operation._tag === "Upload"
          ? operation.destination
          : undefined;
      const requestSession =
        destination && !destination.initial
          ? { accountId: session.accountId, id: session.id }
          : session;
      const send = async (path: string, init?: RequestInit) => {
        sessionSignal(session).throwIfAborted();
        const headers = new Headers(init?.headers);
        for (const [name, value] of Object.entries({
          ...fileRequestHeaders(requestSession),
          ...creationHeaders(destination),
        }))
          headers.set(name, value);
        const response = await fetch(path, {
          ...init,
          headers,
          signal,
          cache: "no-store",
        });
        checkReplicaAccess(response, session.accountId, requestSession.source);
        if (init?.method && !signal.aborted && !denied(response))
          refreshItems(session.accountId, destination ?? requestSession.source);
        return response;
      };
      const expired = Message.SessionExpired({ request });
      const failed = (error: string) => Message.Failed({ request, error });
      switch (operation._tag) {
        case "CreateDocument":
        case "ReadDocument": {
          const response =
            operation._tag === "CreateDocument"
              ? await send(fileDocumentsApi, writeJson("POST", operation.input))
              : await send(fileDocumentApi(operation.id));
          if (denied(response)) return expired;
          if (!response.ok)
            return failed(
              await creationError(response, failureMessages[operation._tag]),
            );
          return Message.DocumentLoaded({
            ...receipt(response),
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
            ...receipt(response),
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
            ...receipt(response),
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
              ...receipt(response),
              request,
              file: Schema.decodeUnknownSync(StoredFile)(await response.json()),
            });
          if (!response.ok && response.status !== 404)
            return failed(failureMessages.Delete);
          return Message.Deleted({
            ...receipt(response),
            request,
            id: operation.id,
          });
        }
        case "Upload": {
          const input = document.getElementById(createUploadInputId);
          const file =
            input instanceof HTMLInputElement ? input.files?.[0] : undefined;
          if (!file) return failed("Choose a file to upload.");
          if (file.size > fileUploadLimit)
            return failed("Choose a file up to 16 MiB.");
          if (!Schema.is(FileName)(file.name))
            return failed("The filename is invalid.");
          const problem = await checkUploadDestination(
            session.accountId,
            destination,
            signal,
          );
          if (problem) return failed(problem);
          const response = await send(filesApi, {
            method: "POST",
            headers: {
              "content-type": file.type || "application/octet-stream",
              [fileNameHeader]: encodeURIComponent(file.name),
              ...(operation.requestId
                ? { [creationRequestHeader]: operation.requestId }
                : {}),
              "x-effect-auth-csrf": "1",
            },
            body: file,
          });
          if (denied(response)) return expired;
          if (!response.ok)
            return failed(
              await creationError(response, failureMessages.Upload),
            );
          return Message.Uploaded({
            ...receipt(response),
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
            ...receipt(response),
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
            ...receipt(response),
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
          ...fileRequestHeaders(session),
        },
        body: file,
      });
      checkReplicaAccess(response, session.accountId, session.source);
      if (response.ok) return finish(true);
      if (response.status === 413 || response.status === 415)
        return finish(invalidImage);
      return finish(failure, denied(response));
    }).pipe(Effect.orElseSucceed(() => finish(failure)));
  },
});

const RefreshItems = Command.define("RefreshFileItems", {
  args: { accountId: Schema.String },
  messages: [Message.FocusUpdated],
  execute: ({ accountId }) =>
    Effect.sync(() => {
      refreshItems(accountId);
      return Message.FocusUpdated();
    }),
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
        fileCacheScope(session),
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
        fileCacheScope(session),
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
        fileCacheScope(session),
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
  {
    category,
    tagFilter,
    relatedTo,
    relationMembers,
  }: Pick<Model, "category" | "tagFilter"> &
    Partial<Pick<Model, "relatedTo" | "relationMembers">>,
) =>
  matchesRelation(file.id, relatedTo, relationMembers) &&
  matchesFileCategory(file, category) &&
  (tagFilter === null || file.tagIds.includes(tagFilter));

// Category routes still have a native file list. Keep its account editor
// index separate from the additional rows, even when two files share an ID.
export type FileListSource = {
  id: string;
  name: string;
  initial: boolean;
  source?: ItemSource;
  index: Pick<typeof FileIndex.Type, "files" | "tags"> | null;
};

export const matchesFileSource = (
  workspace: FileListSource,
  source: typeof FileFilterSource.Type | null,
) =>
  !source
    ? workspace.initial
    : "accessRevision" in source
      ? !!workspace.source && sameItemSource(workspace.source, source)
      : source.workspaceId === workspace.id;

export type FileListRow = StoredFile & {
  workspaceId?: string;
  workspaceName?: string;
  workspaceTags?: ReadonlyMap<string, string>;
};

export const categoryRows = (
  model: Model,
  sources: readonly FileListSource[],
  privateMembers?: ReadonlySet<string>,
): FileListRow[] => {
  const matches = (file: StoredFile) =>
    (!privateMembers || privateMembers.has(file.id)) &&
    matchesFileFilter(file, model);
  const rows: FileListRow[] = [];
  for (const source of sources) {
    if (
      (model.tagFilter && !matchesFileSource(source, model.tagSource)) ||
      (model.relatedTo && !matchesFileSource(source, model.relationSource)) ||
      (privateMembers && !source.initial)
    )
      continue;
    const context = {
      ...(sources.length > 1
        ? { workspaceName: workspaceSourceLabel(source, sources) }
        : {}),
      ...(source.initial
        ? {}
        : {
            workspaceId: source.id,
            workspaceTags: new Map(
              source.index?.tags.map(({ id, name }) => [id, name]),
            ),
          }),
    };
    for (const file of source.index?.files ?? []) {
      if (matches(file)) rows.push({ ...file, ...context });
    }
  }
  return sources.length > 1
    ? rows.sort(
        (a, b) =>
          b.createdAt - a.createdAt ||
          compareBinary(b.id, a.id) ||
          compareFileWorkspaces(a, b),
      )
    : rows;
};

const compareFileWorkspaces = (a: FileListRow, b: FileListRow) =>
  compareBinary(a.workspaceId ?? "", b.workspaceId ?? "");

// The file index already arrives in descending date-added order.
export const fileOrder = {
  default: undefined,
  title: (a: FileListRow, b: FileListRow) =>
    compareItemTitles(a.name, b.name) ||
    compareBinary(a.id, b.id) ||
    compareFileWorkspaces(a, b),
  updated: (a: FileListRow, b: FileListRow) =>
    b.updatedAt - a.updatedAt ||
    compareBinary(b.id, a.id) ||
    compareFileWorkspaces(a, b),
};

const openFile = (file: StoredFile, category: FileCategory) =>
  OutMessage.OpenFile({
    id: file.id,
    category: matchesFileCategory(file, category) ? category : "all",
  });

export const toCategorySheetMessage = (message: typeof Dialog.Message.Type) =>
  Message.GotCategorySheetMessage({ message });

export const closeCategorySheet = () =>
  toCategorySheetMessage(Dialog.Message.RequestedClose());

const foldCategorySheet = Update.foldChild({
  update: Dialog.update,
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
        model.tagSource?.initial === false ||
        model.relationSource?.initial === false ||
        !matchesFileFilter(file, model) ||
        (file.authored && action === "download")
      )
        return { model };
      return {
        model,
        commands: [
          action === "open"
            ? OpenFileRow({ id: file.id })
            : DownloadFileRow({
                id: file.id,
                name: file.name,
                ...(model.session?.source
                  ? { source: model.session.source }
                  : {}),
              }),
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

const submitDocument = (
  model: Model,
  context?: Extract<Message, { _tag: "SubmittedToWorkspace" }>,
): Update.Return<Model, Message> => {
  const { creation, index, request } = model;
  if (!creation || (!context && !index) || request) return { model };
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
      input: { id, title, markdown, tagIds: context?.tagIds ?? tagIds },
      ...(context ? { destination: context.destination } : {}),
    },
  );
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

const changeTagPicker = (
  model: Model,
  id: string,
  open: boolean,
): Update.Return<Model, Message> => {
  if (open)
    return !tagTarget(model, id) || !model.index
      ? { model }
      : { model: { ...model, tagPicker: { id, query: "" } } };
  return {
    model: model.tagPicker?.id === id ? { ...model, tagPicker: null } : model,
  };
};

const toggleTags = (tagIds: readonly string[], value: string) =>
  value === clearTagChoice
    ? []
    : tagIds.includes(value)
      ? tagIds.filter((id) => id !== value)
      : [...tagIds, value];

const pickTag = (
  model: Model,
  id: string,
  value: string,
): Update.Return<Model, Message> => {
  const picker = model.tagPicker;
  const target = tagTarget(model, id);
  if (!target || picker?.id !== id || model.request) return { model };
  const { tagIds } = target;
  const { choices } = tagChoices(picker.query, tagIds, model.index?.tags ?? []);
  if (
    value !== clearTagChoice &&
    !choices.some((choice) => choice.id === value && !choice.disabled)
  )
    return { model };
  const name = value.startsWith(createTagPrefix)
    ? value.slice(createTagPrefix.length)
    : null;
  if (model.creation)
    return name
      ? start(model, { _tag: "AddDraftTag", id, name })
      : {
          model: {
            ...model,
            creation: {
              ...model.creation,
              tagIds: toggleTags(tagIds, value),
              error: null,
            },
          },
        };
  if (!("revision" in target)) return { model };
  return start(model, {
    _tag: "Tags",
    id,
    revision: target.revision,
    tagIds: name ? tagIds : toggleTags(tagIds, value),
    ...(name ? { newTagName: name } : {}),
  });
};

const withDocument = (model: Model, id: string, draft: Edits.Draft): Model => ({
  ...model,
  documents: { ...model.documents, [id]: draft },
});

const queueDocument = (model: Model, id: string, draft: Edits.Draft) =>
  withDocument(model, id, { ...draft, timer: null, queued: true });

// Opening a document from another collection must not change the Files view.
const selectFileDetail = (model: Model, id: string | null): Model => {
  const previous = model.selectedId;
  if (id === previous) return model;
  const draft = previous && model.documents[previous];
  return {
    ...(previous && draft && draft.timer
      ? queueDocument(model, previous, draft)
      : model),
    selectedId: id,
    tagPicker: null,
    previewFailed: false,
    editingRawMarkdown: false,
    documentLoadFailed: null,
    deleteDialogOpen: false,
    deletion: null,
    rename: model.rename?.id === id ? model.rename : null,
    error: model.documentLoadFailed ? null : model.error,
  };
};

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

export const hasUnsavedSelectedFile = (model: Model) => {
  const file = selectedFile(model);
  if (!file) return false;
  const draft = model.documents[file.id];
  return (
    (model.rename?.id === file.id && model.rename.name !== file.name) ||
    Boolean(draft && (Edits.changed(draft) || Edits.uploading(draft)))
  );
};

const applyIndex = (model: Model, index: typeof FileIndex.Type): Model => {
  if (
    index.version < model.minimumVersion ||
    (model.index && index.version < model.index.version)
  )
    return model;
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

const closeListMenus = (model: Model): Model => ({
  ...model,
  filterMenu,
  actions: closedActions,
  collectionView: { ...model.collectionView, open: false },
});

type FileView = Extract<SavedViewDefinition, { source: "files" }>;

export const definition = ({
  category,
  tagFilter,
  tagSource,
  relatedTo,
  relationSource,
  collectionView,
}: Model): FileView => ({
  source: "files",
  query: {
    category,
    tagFilter: tagSource?.initial === false ? null : tagFilter,
    ...(tagFilter &&
      tagSource?.initial === false && {
        workspaceTag: { workspaceId: tagSource.workspaceId, id: tagFilter },
      }),
    ...(relatedTo &&
      (relationSource?.initial === false
        ? {
            workspaceRelated: {
              workspaceId: relationSource.workspaceId,
              id: relatedTo,
            },
          }
        : { relatedTo })),
  },
  layout: collectionView.layout,
  sort: collectionView.sort === "workspace" ? "default" : collectionView.sort,
  grouped: collectionView.grouped,
  columns: CollectionView.visibleColumns(collectionView, fileColumns),
});

export const applyView = (model: Model, saved: FileView): Model => {
  const { category, relatedTo, tagFilter, workspaceTag, workspaceRelated } =
    saved.query;
  return {
    ...closeListMenus(model),
    category,
    relatedTo: workspaceRelated?.id ?? relatedTo ?? null,
    relationSource: workspaceRelated
      ? { workspaceId: workspaceRelated.workspaceId, initial: false }
      : null,
    relationMembers: null,
    tagFilter: workspaceTag?.id ?? tagFilter,
    tagSource: workspaceTag
      ? { workspaceId: workspaceTag.workspaceId, initial: false }
      : null,
    collectionView: CollectionView.fromDefinition(saved, fileColumns),
  };
};

const withLayout = (model: Model, layout: Model["layout"]): Model => {
  const next = { ...model, layout };
  return isListVisible(model) && !isListVisible(next)
    ? closeListMenus(next)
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
      Left: () => ({ model: selectFileDetail(closeListMenus(model), null) }),
      OpenedDetail: ({ id }) => ({ model: selectFileDetail(model, id) }),
      LeftDetail: () => ({ model: selectFileDetail(model, null) }),
      Opened: ({ id, category, refresh }) => {
        const current =
          refresh || id !== model.selectedId || category !== model.category
            ? { ...closeListMenus(model), category }
            : model;
        return {
          model: selectFileDetail(current, id),
          ...(id === null && model.selectedId && !selectedFile(model)
            ? { commands: [FocusFileHeader()] }
            : {}),
        };
      },
      Retried: () => {
        if (model.documentLoadFailed)
          return { model: { ...model, documentLoadFailed: null, error: null } };
        return model.session
          ? {
              model: { ...model, error: null },
              commands: [
                FocusFileHeader(),
                RefreshItems({ accountId: model.session.accountId }),
              ],
            }
          : { model };
      },
      GotCategorySheetMessage: ({ message }) =>
        foldCategorySheet(model, message),
      IndexChanged: ({ accountId, index }) => {
        if (
          accountId !== model.session?.accountId ||
          (model.index && index.version <= model.index.version)
        )
          return { model };
        // The parent keeps the latest confirmed snapshot. Reconcile it once
        // a pending write returns its version, preserving local drafts.
        const operation = model.request?.operation._tag;
        if (
          model.index &&
          operation &&
          operation !== "ReadDocument" &&
          operation !== "SaveDocument"
        )
          return { model };
        return {
          model: applyIndex(
            model.index ? model : { ...model, error: null },
            index,
          ),
        };
      },
      IndexUnavailable: ({ accountId }) => ({
        model:
          model.index || accountId !== model.session?.accountId
            ? model
            : { ...model, error: "Could not load files. Try again." },
      }),
      FocusUpdated: () => ({ model }),
      GotActionMenu: ({ message }) => foldActionMenu(model, message),
      Unmounted: () => ({ model: closeListMenus(model) }),
      ActivatedFileAction: () => ({ model }),
      PickedFile: ({ selected }) =>
        selected ? start(model, { _tag: "Upload" }) : { model },
      SubmittedUpload: ({ destination, requestId }) =>
        start(model, { _tag: "Upload", destination, requestId }),
      ChangedFilterMenu: ({ open }) => ({
        model: {
          ...(open ? closeListMenus(model) : model),
          filterMenu: { ...model.filterMenu, isOpen: open },
        },
      }),
      GotCollectionView: ({ message }) => {
        const collectionView = CollectionView.update(
          model.collectionView,
          message,
        );
        return {
          model: {
            ...(collectionView.open ? closeListMenus(model) : model),
            collectionView,
          },
        };
      },
      SelectedRelation: ({ id, source }) => ({
        model: {
          ...closeListMenus(model),
          relatedTo: id,
          relationSource: id ? (source ?? null) : null,
          relationMembers: null,
        },
      }),
      SelectedTagFilter: ({ value, source }) => ({
        model: {
          ...model,
          tagFilter: value,
          tagSource: value ? (source ?? null) : null,
        },
      }),
      ClearedTagFilter: () => ({
        model: { ...model, filterMenu, tagFilter: null, tagSource: null },
        ...(model.filterMenu.isOpen ? {} : { commands: [FocusTagFilter()] }),
      }),
      ChangedTagPicker: ({ id, open }) => changeTagPicker(model, id, open),
      QueriedTagPicker: ({ id, query }) => ({
        model:
          model.tagPicker?.id === id
            ? { ...model, tagPicker: { id, query } }
            : model,
      }),
      PickedTagOption: ({ id, value }) => pickTag(model, id, value),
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
      OpenedCreate: () => {
        if (model.creation || model.deletion) return { model };
        const next = {
          ...model,
          tagPicker: null,
          creation: {
            id: crypto.randomUUID(),
            title: "",
            markdown: "",
            tagIds: [],
            error: null,
          },
        };
        return { model: next };
      },
      ClosedCreate: () => ({
        model:
          model.creation && !writingCreation(model)
            ? { ...model, creation: null, tagPicker: null }
            : model,
      }),
      DismissedCreate: () =>
        model.creation && model.tagPicker?.id === model.creation.id
          ? changeTagPicker(model, model.creation.id, false)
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
      CreatedDocument: () => submitDocument(model),
      SubmittedToWorkspace: (context) => submitDocument(model, context),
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
              commands: model.session
                ? [
                    ...commands,
                    RefreshItems({ accountId: model.session.accountId }),
                  ]
                : commands,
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
            tagSource: null,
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
        return {
          model:
            draft && Edits.changed(draft)
              ? queueDocument(model, id, draft)
              : model,
        };
      },
      DocumentDebounced: ({ id, timer }) => {
        const draft = model.documents[id];
        return {
          model:
            draft?.timer === timer ? queueDocument(model, id, draft) : model,
        };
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
        const { id, revision, name, authored } = file;
        return {
          model: {
            ...model,
            deleteDialogOpen: true,
            deletion: {
              id,
              revision,
              name,
              authored,
              completed: false,
              error: null,
            },
          },
        };
      },
      ConfirmedDelete: () => {
        const { deletion } = model;
        const file = selectedFile(model);
        if (
          !model.deleteDialogOpen ||
          !deletion ||
          model.request ||
          file?.id !== deletion.id ||
          file.revision !== deletion.revision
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
      DismissedDeleteDialog: () => ({
        model:
          model.deleteDialogOpen && model.request?.operation._tag !== "Delete"
            ? { ...model, deleteDialogOpen: false }
            : model,
      }),
      ClosedDeleteDialog: () => {
        const { deletion } = model;
        if (!deletion || model.deleteDialogOpen) return { model };
        const closed = { model: { ...model, deletion: null } };
        if (deletion.id !== model.selectedId) return closed;
        return deletion.completed
          ? {
              ...closed,
              outMessage: OutMessage.OpenList({ mode: "replace" }),
            }
          : selectedFile(model)
            ? closed
            : { ...closed, commands: [FocusFileHeader()] };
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
        };
        const result: Update.ReturnWithOutMessage<Model, Message, OutMessage> =
          model.deletion?.id === id && model.deleteDialogOpen
            ? {
                model: {
                  ...next,
                  deleteDialogOpen: false,
                  deletion: { ...model.deletion, completed: true },
                },
              }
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
        model: replaceFile({ ...model, request: null }, file),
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
              tagSource: null,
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
        const next = replaceFile({ ...model, request: null }, file);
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

export const update = (
  model: Model,
  message: Message,
  confirmed?: typeof FileIndex.Type | null,
) => {
  const operation = model.request?.operation._tag;
  const finishedWrite =
    "request" in message &&
    message.request === model.request?.id &&
    operation !== "ReadDocument" &&
    message._tag !== "SessionExpired";
  const version =
    finishedWrite && "filesVersion" in message
      ? message.filesVersion
      : undefined;
  const currentModel =
    version !== undefined && version > model.minimumVersion
      ? { ...model, minimumVersion: version }
      : model;
  const change = transition(currentModel, message);
  // A notification can arrive before its HTTP response. Accept a newer
  // confirmed snapshot, never one predating a write we have just displayed.
  const step =
    finishedWrite &&
    confirmed &&
    confirmed.version > (change.model.index?.version ?? -1) &&
    (version !== undefined || message._tag === "Failed")
      ? { ...change, model: applyIndex(change.model, confirmed) }
      : change;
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
  return result;
};
