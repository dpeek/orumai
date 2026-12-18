import { checkReplicaAccess } from "./browser-replica-caches.ts";
import {
  alert,
  alertDialog,
  button,
  buttonClassName,
  linkedCollection,
  detailHeader,
  detailProperties,
  Dialog,
  empty,
  filesIconPaths,
  input,
  ItemActionMenu,
  navigationDrawer,
  navigationLinks,
  outlineIcon,
  textarea,
  timestamp,
  trashIconPaths,
  visuallyHiddenStatus,
} from "@orumai/ui";
import { Effect, Option, Schema, Stream } from "effect";
import { Mount, Submodel } from "foldkit";
import type { ChildAttribute, Html, HtmlBuilder } from "foldkit/html";
import * as CollectionView from "./collection-view.ts";
import { fileSize, renderPdf } from "./file-display.ts";
import {
  imagePreviewLimit,
  matchesImagePreview,
  readCachedImagePreview,
} from "./file-image-preview-cache.ts";
import { onScopeRevoked } from "./replica-scope.ts";
import { cacheConfirmedImagePreview } from "./file-item-caches.ts";
import { filterMenu } from "./filter-menu.ts";
import { fileSelectionHash } from "./collection-location.ts";
import { fileTagGroups, type FileListScope } from "./file-list-workspaces.ts";
import {
  documentMarkdownLimit,
  documentTitleLimit,
  fileContentApi,
  FileCategory,
  fileImagesApi,
  fileListPath,
  fileNameLimit,
  filePreviewRevisionHeader,
  FileIndex,
  ImagePreviewType,
  filePath,
  FileRename,
  fileUploadLimit,
  StoredFile,
} from "./files-contract.ts";
import {
  categoryRows,
  type FileListRow,
  creationTitleId,
  documentLoadFailed,
  fileActionMenu,
  fileActionsId,
  fileDeleteButtonId,
  fileDeleteDialogId,
  fileOrder,
  fileType,
  isListVisible,
  matchesFileCategory,
  matchesFileSource,
  Message,
  Session,
  sessionSignal,
  fileCacheScope,
  fileRequestHeaders,
  renameFileButtonId,
  selectedFile,
  tagPickerId,
  writingCreation,
  toActionMenuMessage,
  toCategorySheetMessage,
  type Model,
} from "./files.ts";
import {
  workspaceItemKey,
  type WorkspaceItemRef,
} from "./item-reference-contract.ts";
import { ItemId, type Tag } from "./items-contract.ts";
import { editorMediaUrl } from "./item-sync-contract.ts";
import {
  FocusDetail,
  itemDetail,
  itemPropertyStrip,
  type ItemDetailInputs,
} from "./item-detail.ts";
import { markdownEditor } from "./markdown-editor-contract.ts";
import { savedViewPath } from "./saved-views-contract.ts";
import { changed, uploading } from "./file-document-edits.ts";
import { tagCombobox } from "./tag-picker-view.ts";
import {
  type ScreenSwitcherInputs,
  screenHeader,
  screenHeaderBack,
  isWorkspaceSplit,
  WatchWorkspaceWidth,
  workspace,
  workspaceLayoutButton,
  workspaceListSkeleton,
} from "./workspace.ts";

const RenderPdf = Mount.define("RenderFilePdf", {
  args: { id: ItemId, session: Session },
  messages: [Message.PreviewReady, Message.PreviewFailed],
  execute: ({ element, id, session }) =>
    Effect.tryPromise(async (lifetime) => {
      const signal = AbortSignal.any([lifetime, sessionSignal(session)]);
      signal.throwIfAborted();
      const response = await fetch(fileContentApi(id, "preview"), {
        cache: "no-store",
        headers: fileRequestHeaders(session),
        signal,
      });
      checkReplicaAccess(response, session.accountId, session.source);
      if (!response.ok) return Message.PreviewFailed({ id });
      const canvas = await renderPdf(await response.arrayBuffer());
      if (!signal.aborted && element.isConnected)
        element.replaceChildren(canvas);
      return Message.PreviewReady({ id });
    }).pipe(Effect.catch(() => Effect.succeed(Message.PreviewFailed({ id })))),
});

const RenderImage = Mount.defineStream("RenderFileImage", {
  args: {
    session: Session,
    id: ItemId,
    revision: ItemId,
    previewType: ImagePreviewType,
    size: StoredFile.fields.size,
    version: FileIndex.fields.version,
  },
  messages: [Message.ImagePreviewFailed, Message.ImagePreviewDenied],
  execute: ({ element, session, version, ...file }) => {
    if (!(element instanceof HTMLImageElement)) return Stream.empty;
    const { id, revision } = file;
    const target = { id, revision, sessionId: session.id };
    return Stream.fromEffect(
      Effect.gen(function* () {
        let url: string | undefined;
        const removeImage = () => {
          if (url) {
            element.removeAttribute("src");
            URL.revokeObjectURL(url);
            url = undefined;
          }
        };
        const unwatch = onScopeRevoked(fileCacheScope(session), removeImage);
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            unwatch();
            removeImage();
          }),
        );
        return yield* Effect.tryPromise(async (lifetime) => {
          const signal = AbortSignal.any([lifetime, sessionSignal(session)]);
          const isCurrent = () =>
            !signal.aborted &&
            !sessionSignal(session).aborted &&
            element.isConnected;
          if (!isCurrent()) return null;
          const cached =
            file.size <= imagePreviewLimit
              ? await readCachedImagePreview(
                  fileCacheScope(session),
                  file,
                  isCurrent,
                ).catch(() => null)
              : null;
          if (!isCurrent()) return null;
          let body = cached?.body;
          if (!body) {
            const response = await fetch(fileContentApi(id, "preview"), {
              cache: "no-store",
              headers: fileRequestHeaders(session),
              signal,
            });
            checkReplicaAccess(response, session.accountId, session.source);
            if (response.status === 401 || response.status === 403)
              return isCurrent() ? Message.ImagePreviewDenied(target) : null;
            if (
              !response.ok ||
              response.headers.get(filePreviewRevisionHeader) !== revision ||
              response.headers.get("content-type") !== file.previewType
            )
              throw new Error("Image preview metadata changed");
            body = await response.blob();
            if (!matchesImagePreview(body, file))
              throw new Error("Image preview body changed");
          }
          if (!isCurrent()) return null;
          url = URL.createObjectURL(body);
          element.src = url;
          await element.decode();
          if (!cached?.body && cached && isCurrent()) {
            void cacheConfirmedImagePreview(
              fileCacheScope(session),
              file,
              body,
              version,
              cached.generation,
              isCurrent,
            ).catch(() => {});
          }
          return null;
        }).pipe(
          Effect.orElseSucceed(() =>
            sessionSignal(session).aborted || !element.isConnected
              ? null
              : Message.ImagePreviewFailed(target),
          ),
        );
      }),
    ).pipe(
      Stream.filter((message) => message !== null),
      Stream.concat(Stream.never),
      Stream.scoped,
    );
  },
});

const downloadIconPaths = ["M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"];
const downloadIcon = (h: HtmlBuilder<Message>) =>
  outlineIcon(h, downloadIconPaths);

const fileIconPaths = ["M6 3h8l4 4v14H6zM14 3v5h4"];
const fileTypes = {
  image: {
    label: "Image",
    paths: ["M3 4h18v16H3z", "M3 16l5-5 4 4 3-3 6 6M15 8h.01"],
  },
  pdf: { label: "PDF", paths: [...fileIconPaths, "M9 17l2-5 4 5H9"] },
  text: { label: "Text file", paths: [...fileIconPaths, "M9 12h6m-6 4h6"] },
  document: { label: "Document", paths: fileIconPaths },
  audio: {
    label: "Audio",
    paths: [
      "M9 18V6l11-2v12M9 18a2.5 2 0 1 1-5 0 2.5 2 0 1 1 5 0Zm11-2a2.5 2 0 1 1-5 0 2.5 2 0 1 1 5 0Z",
    ],
  },
  video: { label: "Video", paths: ["M3 4h18v16H3z", "m10 8 6 4-6 4z"] },
  archive: { label: "Archive", paths: ["M3 4h18v5H3zM5 9v11h14V9m-9 4h4"] },
  other: { label: "File", paths: fileIconPaths },
};

const fileCategories = {
  all: { label: "All files", paths: filesIconPaths, empty: "No files yet" },
  image: { ...fileTypes.image, label: "Images", empty: "No images yet" },
  document: {
    ...fileTypes.document,
    label: "Documents",
    empty: "No documents yet",
  },
};

const fileNavigationLabel = "Files navigation";
const fileNavigation = (category: FileCategory, h: HtmlBuilder<Message>) =>
  navigationLinks(
    {
      label: fileNavigationLabel,
      variant: "sidebar",
      destinations: FileCategory.literals.map((id) => ({
        href: fileListPath(id),
        label: fileCategories[id].label,
        icon: outlineIcon(h, fileCategories[id].paths),
        current: category === id,
      })),
    },
    h,
  );

const downloadLink = (
  file: StoredFile,
  session: Model["session"],
  h: HtmlBuilder<Message>,
) =>
  h.a(
    [
      h.Href(
        editorMediaUrl(fileContentApi(file.id, "download"), session?.source),
      ),
      h.Download(file.name),
      h.DataAttribute("slot", "button"),
      h.AriaLabel(`Download ${file.name}`),
      h.Title(`Download ${file.name}`),
      h.Class(buttonClassName({ variant: "ghost", size: "icon-sm" })),
    ],
    [downloadIcon(h)],
  );

const deleteFileDialog = (model: Model, h: HtmlBuilder<Message>) => {
  const { deletion } = model;
  const pending =
    model.request?.operation._tag === "Delete" || deletion?.completed === true;
  const file = selectedFile(model);
  const stale =
    !!deletion &&
    (deletion.id !== file?.id || deletion.revision !== file.revision);
  return alertDialog(
    {
      id: fileDeleteDialogId,
      triggerId: fileDeleteButtonId,
      open: model.deleteDialogOpen,
      title: "Delete file?",
      description: `“${deletion?.name ?? ""}” will be permanently deleted${deletion?.authored ? " along with its images" : ""}.`,
      confirmLabel: "Delete file",
      pendingLabel: "Deleting…",
      pending,
      disabled: stale,
      error: deletion?.completed
        ? null
        : stale
          ? "This file changed elsewhere. Close this dialog and review the latest version before deleting."
          : (deletion?.error ?? null),
      onConfirm: Message.ConfirmedDelete,
      onDismiss: Message.DismissedDeleteDialog,
      onClosed: Message.ClosedDeleteDialog,
    },
    h,
  );
};

const documentTitle = (
  model: Model,
  file: StoredFile,
  h: HtmlBuilder<Message>,
) => {
  const draft = model.documents[file.id];
  if (!draft) return h.h2([], [file.name]);
  const blur = Message.BlurredDocument({ id: file.id });
  return h.div(
    [h.Class("task-document-title file-document-title")],
    [
      h.h2(
        [h.Class("task-document-title-text")],
        [
          h.span(
            [
              h.Class("task-document-input"),
              h.DataAttribute("value", draft.title),
            ],
            [
              h.textarea([
                h.Rows(1),
                h.AriaLabel("Document title"),
                h.Value(draft.title),
                h.Maxlength(documentTitleLimit),
                h.Placeholder("Document title"),
                h.AriaInvalid(!draft.title.trim()),
                h.OnInput((value) =>
                  Message.EditedDocument({
                    id: file.id,
                    field: "title",
                    value: value.replace(/[\r\n]+/gu, " "),
                  }),
                ),
                h.OnBlur(blur),
                h.OnKeyDownPreventDefault((key) =>
                  key === "Enter" ? Option.some(blur) : Option.none(),
                ),
              ]),
            ],
          ),
        ],
      ),
      draft.title.trim()
        ? h.empty
        : h.p(
            [h.Role("status"), h.Class("task-title-error")],
            ["Enter a document title."],
          ),
    ],
  );
};

const uploadedFileTitle = (
  model: Model,
  file: StoredFile,
  h: HtmlBuilder<Message>,
) => {
  const rename = model.rename;
  if (rename?.id !== file.id)
    return h.div(
      [h.Class("file-name-heading")],
      [
        h.h2([], [file.name]),
        button(
          {
            variant: "ghost",
            size: "icon-sm",
            ariaLabel: "Rename file",
            attributes: [h.Id(renameFileButtonId), h.Title("Rename file")],
            disabled: model.request !== null || model.deletion !== null,
            onClick: Message.OpenedRename(),
            children: [
              outlineIcon(h, [
                "m4 16 11-11a2.8 2.8 0 0 1 4 4L8 20H4v-4zm9-9 4 4",
              ]),
            ],
          },
          h,
        ),
      ],
    );
  const saving = model.request?.operation._tag === "Rename";
  const errorId = "file-rename-error";
  return h.form(
    [
      h.Class("file-rename"),
      h.OnSubmit(Message.SubmittedRename()),
      h.OnKeyDownPreventDefault((key) =>
        key === "Escape" && !saving
          ? Option.some(Message.CanceledRename())
          : Option.none(),
      ),
    ],
    [
      h.div(
        [h.Class("file-rename-controls")],
        [
          input<Message>(
            [
              h.Type("text"),
              h.AriaLabel("Filename"),
              h.Value(rename.name),
              h.Maxlength(fileNameLimit),
              h.Readonly(saving),
              h.Spellcheck(false),
              h.AriaInvalid(!!rename.error && !Schema.is(FileRename)(rename)),
              ...(rename.error ? [h.AriaDescribedBy(errorId)] : []),
              h.OnInput((name) => Message.EditedRename({ name })),
              h.OnMount(FocusDetail()),
            ],
            h,
          ),
          button(
            {
              type: "submit",
              size: "sm",
              disabled: model.request !== null || model.deletion !== null,
              focusableWhenDisabled: saving,
              attributes: [h.AriaBusy(saving)],
              children: [saving ? "Saving…" : "Save"],
            },
            h,
          ),
          button(
            {
              variant: "ghost",
              size: "sm",
              disabled: saving,
              onClick: Message.CanceledRename(),
              children: ["Cancel"],
            },
            h,
          ),
        ],
      ),
      alert(
        {
          message: rename.error,
          messageId: errorId,
          severity: "error",
          announcement: "alert",
        },
        h,
      ),
    ],
  );
};

const documentEditor = (
  model: Model,
  file: StoredFile,
  available: boolean,
  h: HtmlBuilder<Message>,
) => {
  const draft = model.documents[file.id];
  if (!draft)
    return h.p(
      [h.Role("status")],
      [
        documentLoadFailed(model, file)
          ? "Document body is unavailable."
          : "Loading document…",
      ],
    );
  const editor = markdownEditor.withMessage(h);
  const editMarkdown = (value: string) =>
    Message.EditedDocument({ id: file.id, field: "markdown", value });
  const blur = Message.BlurredDocument({ id: file.id });
  const excess = draft.markdown.length - documentMarkdownLimit;
  const limitErrorId = `file-markdown-limit-${file.id}`;
  const saving =
    model.request?.operation._tag === "SaveDocument" &&
    model.request.operation.id === file.id;
  const message = !available
    ? "This document is unavailable. Your edits are still here."
    : draft.latest
      ? "This document changed elsewhere. Your edits are still here."
      : draft.error;
  return h.div(
    [h.Class("file-document-editor")],
    [
      model.editingRawMarkdown
        ? h.div(
            [h.Class("file-markdown-source")],
            [
              textarea<Message>(
                [
                  h.AriaLabel("Raw Markdown"),
                  h.Rows(14),
                  h.Spellcheck(false),
                  h.Value(draft.markdown),
                  h.Placeholder("Write something…"),
                  h.AriaInvalid(excess > 0),
                  ...(excess > 0 ? [h.AriaDescribedBy(limitErrorId)] : []),
                  h.OnInput(editMarkdown),
                  h.OnBlur(blur),
                ],
                h,
              ),
              h.p(
                [
                  h.Id(limitErrorId),
                  h.Role("status"),
                  h.Class("task-description-error"),
                ],
                excess > 0
                  ? [
                      `Remove ${excess.toLocaleString()} ${excess === 1 ? "character" : "characters"} to save. The Markdown limit is ${documentMarkdownLimit.toLocaleString()} characters.`,
                    ]
                  : [],
              ),
            ],
          )
        : editor([
            h.Key(
              model.session
                ? `${fileCacheScope(model.session)}:${file.id}`
                : file.id,
            ),
            editor.ImageSource(model.session?.source ?? null),
            editor.Value(draft.markdown),
            editor.Label("Document body"),
            editor.Placeholder("Write something…"),
            editor.Limit(documentMarkdownLimit),
            editor.ReadOnly(false),
            editor.ImageCollection(fileImagesApi(file.id)),
            editor.Revision(draft.saved.file.revision),
            editor.InlineImageUploads(draft.uploads),
            editor.OnDescriptionEdited(editMarkdown),
            editor.OnDescriptionBlurred(() => blur),
            editor.OnDescriptionImagePasted((image) =>
              Message.PickedDocumentImage({ documentId: file.id, ...image }),
            ),
          ]),
      h.p(
        [h.Role("status"), h.Class("task-save-state")],
        [
          saving
            ? "Saving…"
            : changed(draft) &&
                (draft.timer || draft.queued) &&
                !message &&
                !uploading(draft) &&
                draft.title.trim() &&
                excess <= 0
              ? "Saving…"
              : "",
        ],
      ),
      alert(
        {
          message,
          severity: "error",
          announcement: "status",
          action:
            message && available
              ? h.div(
                  [h.Class("task-edit-recovery")],
                  [
                    button(
                      {
                        variant: "outline",
                        size: "sm",
                        onClick: Message.RetriedDocument({ id: file.id }),
                        children: [
                          draft.latest ? "Apply my edits" : "Retry save",
                        ],
                      },
                      h,
                    ),
                    draft.latest
                      ? button(
                          {
                            variant: "ghost",
                            size: "sm",
                            onClick: Message.DiscardedDocumentEdits({
                              id: file.id,
                            }),
                            children: ["Use saved values"],
                          },
                          h,
                        )
                      : h.empty,
                  ],
                )
              : undefined,
        },
        h,
      ),
    ],
  );
};

const fileTags = (
  model: Model,
  { id, tagIds }: Pick<StoredFile, "id" | "tagIds">,
  item: "document" | "file",
  tags: readonly Tag[],
  h: HtmlBuilder<Message>,
) => {
  const picker = model.tagPicker?.id === id ? model.tagPicker : null;
  return itemPropertyStrip(
    [
      tagCombobox(
        {
          id: tagPickerId(id),
          open: picker !== null,
          query: picker?.query ?? "",
          tags,
          tagIds,
          item,
          disabled:
            !model.index || model.request?.operation._tag === "CreateDocument",
          creatingDisabled: model.request !== null,
          onOpenChange: (open) => Message.ChangedTagPicker({ id, open }),
          onQuery: (query) => Message.QueriedTagPicker({ id, query }),
          onPick: (value) => Message.PickedTagOption({ id, value }),
        },
        h,
      ),
    ],
    h,
  );
};

const sortedTags = (model: Model) =>
  [...(model.index?.tags ?? [])].sort((left, right) =>
    left.name.localeCompare(right.name),
  );

export const createView = Submodel.defineView(
  (
    model: Model,
    {
      initialFocus,
      blocked,
    }: { initialFocus: readonly ChildAttribute[]; blocked: boolean },
    h: HtmlBuilder<Message>,
  ) => {
    const { creation, request } = model;
    if (!creation) return h.empty;
    const submitting = request?.operation._tag === "CreateDocument";
    const editor = markdownEditor.withMessage(h);
    return h.form(
      [h.Class("task-create-form"), h.OnSubmit(Message.CreatedDocument())],
      [
        h.div(
          [h.Class("task-editor task-create-body")],
          [
            h.div(
              [h.Class("task-document-header")],
              [
                h.div(
                  [h.Class("task-document-title-text")],
                  [
                    h.span(
                      [
                        h.Class("task-document-input"),
                        h.DataAttribute("value", creation.title),
                      ],
                      [
                        h.textarea([
                          h.Id(creationTitleId),
                          h.Rows(1),
                          h.AriaLabel("Document title"),
                          h.Value(creation.title),
                          h.Maxlength(documentTitleLimit),
                          h.Placeholder("New document"),
                          h.Readonly(submitting),
                          h.Required(true),
                          ...initialFocus,
                          h.OnInput((value) =>
                            Message.EditedCreation({
                              field: "title",
                              value: value.replace(/[\r\n]+/gu, " "),
                            }),
                          ),
                          h.OnKeyDownPreventDefault((key) =>
                            key === "Enter"
                              ? Option.some(Message.CreatedDocument())
                              : Option.none(),
                          ),
                        ]),
                      ],
                    ),
                  ],
                ),
              ],
            ),
            editor([
              editor.Value(creation.markdown),
              editor.Label("Document body"),
              editor.Placeholder("Write something…"),
              editor.Limit(documentMarkdownLimit),
              editor.ReadOnly(submitting),
              editor.OnDescriptionEdited((value) =>
                Message.EditedCreation({ field: "markdown", value }),
              ),
            ]),
            alert(
              {
                message: creation.error,
                severity: "error",
                announcement: "status",
              },
              h,
            ),
          ],
        ),
        h.div(
          [h.Class("task-create-footer")],
          [
            Dialog.footer(
              [
                button(
                  {
                    variant: "outline",
                    size: "sm",
                    disabled: writingCreation(model),
                    onClick: Message.ClosedCreate(),
                    children: ["Cancel"],
                  },
                  h,
                ),
                button(
                  {
                    type: "submit",
                    size: "sm",
                    focusableWhenDisabled: submitting,
                    disabled:
                      request !== null ||
                      blocked ||
                      !creation.title.trim() ||
                      creation.markdown.length > documentMarkdownLimit,
                    children: [submitting ? "Creating…" : "Create document"],
                  },
                  h,
                ),
              ],
              h,
            ),
          ],
        ),
      ],
    );
  },
);

const fileDetail = (
  model: Model,
  tags: readonly Tag[],
  { related }: ItemDetailInputs,
  h: HtmlBuilder<Message>,
  header?: Html,
  dialog?: Html,
) => {
  const savedFile = selectedFile(model);
  const id = model.selectedId;
  const draft = id ? model.documents[id] : undefined;
  const file = savedFile ?? (draft && changed(draft) ? draft.saved.file : null);
  const body = () => {
    if (!file) {
      const loading = model.request || (!model.index && !model.error);
      return {
        status: h.p(model.error || loading ? [] : [h.Role("status")], [
          loading
            ? "Loading file…"
            : model.index
              ? "File not found."
              : "File details are unavailable.",
        ]),
      };
    }
    return {
      related: savedFile ? related : null,
      sections: [
        detailHeader(
          {
            title: file.authored
              ? documentTitle(model, file, h)
              : uploadedFileTitle(model, file, h),
          },
          h,
        ),
        file.authored
          ? h.empty
          : detailProperties(
              [
                { label: "Media type", value: file.mediaType },
                ...(fileType(file) === "image"
                  ? []
                  : [
                      {
                        label: "Size",
                        value: h.span(
                          [
                            h.Title(
                              `${new Intl.NumberFormat().format(file.size)} bytes`,
                            ),
                          ],
                          [fileSize(file.size)],
                        ),
                      },
                    ]),
              ],
              h,
            ),
        savedFile
          ? fileTags(model, file, file.authored ? "document" : "file", tags, h)
          : h.empty,
        alert(
          {
            message: model.previewFailed
              ? "Could not preview this file."
              : null,
            severity: "error",
            announcement: "status",
          },
          h,
        ),
        ...(file.authored
          ? [documentEditor(model, file, savedFile !== null, h)]
          : []),
        ...(model.previewFailed
          ? []
          : model.session && file.previewType === "application/pdf"
            ? [
                h.div(
                  [
                    h.Class("file-preview"),
                    h.Key(`${fileCacheScope(model.session)}:${file.revision}`),
                    h.OnMount(
                      RenderPdf({ id: file.id, session: model.session }),
                    ),
                  ],
                  [h.p([h.Role("status")], ["Loading PDF preview…"])],
                ),
              ]
            : model.session &&
                model.index &&
                savedFile &&
                !file.authored &&
                Schema.is(ImagePreviewType)(file.previewType)
              ? [
                  h.img([
                    h.Key(
                      `${fileCacheScope(model.session)}:${model.session.id}:${file.revision}`,
                    ),
                    h.Class("file-preview-image"),
                    h.Alt(file.name),
                    h.OnMount(
                      RenderImage({
                        session: model.session,
                        id: file.id,
                        revision: file.revision,
                        previewType: file.previewType,
                        size: file.size,
                        version: model.index.version,
                      }),
                    ),
                  ]),
                ]
              : []),
      ],
    };
  };
  return itemDetail(
    { id: id ?? "", kind: "file", header, body: body(), dialog },
    h,
  );
};

const fileFilters = (
  model: Model,
  scope: FileListScope,
  h: HtmlBuilder<Message>,
) => {
  const tags = fileTagGroups(scope);
  return filterMenu(
    {
      model: model.filterMenu,
      categories: [
        {
          id: "tags",
          label: "Tags",
          radio: true,
          items: [
            {
              id: "all",
              label: "All tags",
              checked: model.tagFilter === null,
              message: Message.SelectedTagFilter({ value: null }),
            },
            ...tags.flatMap((workspace) =>
              workspace.tags.map(({ id, name }) => ({
                id: workspaceItemKey({ workspaceId: workspace.id, id }),
                label: workspace.label ? `${name} · ${workspace.label}` : name,
                checked:
                  model.tagFilter === id &&
                  matchesFileSource(workspace, model.tagSource),
                message: Message.SelectedTagFilter({
                  value: id,
                  ...(workspace.source && { source: workspace.source }),
                }),
              })),
            ),
          ],
        },
      ],
      count: model.tagFilter === null ? 0 : 1,
      clear: Message.ClearedTagFilter(),
      onOpenChange: (open) => Message.ChangedFilterMenu({ open }),
    },
    h,
  );
};

const fileMetadata = (
  file: FileListRow,
  tagMap: ReadonlyMap<string, string>,
  h: HtmlBuilder<Message>,
) => {
  const metadata = [
    ...(file.workspaceName ? [h.span([], [file.workspaceName])] : []),
    ...(file.authored || fileType(file) === "image"
      ? []
      : [h.span([], [fileSize(file.size)])]),
    ...file.tagIds.flatMap((id) => {
      const name = (file.workspaceTags ?? tagMap).get(id);
      return name ? [h.span([h.Key(id), h.Class("task-tag")], [name])] : [];
    }),
  ];
  return metadata.length
    ? h.div([h.Class("file-row-metadata")], metadata)
    : undefined;
};

const fileLink = (
  file: FileListRow,
  model: Model,
  h: HtmlBuilder<Message>,
  viewId?: string,
  selection?: WorkspaceItemRef | null,
) => {
  const { label, paths } = fileTypes[fileType(file)];
  return {
    href: file.workspaceId
      ? fileListPath(model.category) +
        fileSelectionHash({ workspaceId: file.workspaceId, id: file.id })
      : viewId
        ? savedViewPath(viewId, file.id)
        : filePath(file.id, model.category),
    title: file.name,
    media: h.span(
      [
        h.Class("file-type-icon"),
        h.Role("img"),
        h.AriaLabel(label),
        h.Title(label),
      ],
      [outlineIcon(h, paths)],
    ),
    attributes: file.workspaceId
      ? selection?.workspaceId === file.workspaceId && selection.id === file.id
        ? [h.AriaCurrent("page")]
        : []
      : [
          ...ItemActionMenu.rowLinkAttributes(fileActionsId, file.id, h),
          ...(model.selectedId === file.id ? [h.AriaCurrent("page")] : []),
        ],
  };
};

const groupLabels = {
  image: "Images",
  pdf: "PDFs",
  text: "Text files",
  document: "Documents",
  audio: "Audio",
  video: "Videos",
  archive: "Archives",
  other: "Other files",
};

const fileGroup = (file: StoredFile) => {
  const key = fileType(file);
  return { key, label: groupLabels[key] };
};

const fileActions = (
  file: StoredFile,
  model: Model,
  h: HtmlBuilder<Message>,
) => {
  const items = [
    {
      action: "open",
      label: "Open",
      iconPaths: filesIconPaths,
      disabled: false,
    },
    ...(file.authored
      ? []
      : [
          {
            action: "download" as const,
            label: "Download",
            iconPaths: downloadIconPaths,
            disabled: false,
          },
        ]),
  ] as const;
  return fileActionMenu.view(
    {
      model: model.actions,
      rowKey: file.id,
      label: `Actions for ${file.name}`,
      items,
      alwaysShowTrigger: model.collectionView.layout === "table",
      toParentMessage: toActionMenuMessage,
    },
    h,
  );
};

type ViewInputs = {
  scope: FileListScope;
  selection?: WorkspaceItemRef | null;
  scopedDetail?: () => Html;
  privateMembers?: ReadonlySet<string>;
  savedViews: () => Html;
  relationFilter: () => Html;
  viewId?: string;
};
const optionalColumns = (grouped: boolean) => [
  ...(grouped ? [] : [{ key: "type", label: "Type" }]),
  { key: "updated", label: "Updated" },
];
const fileList = (
  model: Model,
  tags: readonly Tag[],
  { viewId, scope, privateMembers, selection }: ViewInputs,
  h: HtmlBuilder<Message>,
) => {
  const { workspaces, loading, unavailable } = scope;
  const files = categoryRows(model, workspaces, privateMembers);
  const showUnavailable =
    unavailable.length > 0 &&
    !(
      workspaces.length === 1 &&
      workspaces[0]?.initial &&
      !model.index &&
      model.error
    );
  const tagMap = new Map(tags.map((tag) => [tag.id, tag.name]));
  const tagHidesCategory =
    model.tagFilter !== null &&
    files.length === 0 &&
    workspaces.some(({ index }) =>
      index?.files.some((file) => matchesFileCategory(file, model.category)),
    );
  const category = fileCategories[model.category];
  const emptyTitle =
    loading || unavailable.length || files.length
      ? null
      : model.relatedTo || privateMembers
        ? "No matching related files"
        : tagHidesCategory
          ? "No files match this tag"
          : category.empty;
  const { layout, grouped, sort } = model.collectionView;
  const rowAttributes = (file: FileListRow) =>
    file.workspaceId ? [] : ItemActionMenu.rowAttributes(h);
  const props = {
    rows: files,
    key: (file: FileListRow) =>
      file.workspaceId
        ? workspaceItemKey({ workspaceId: file.workspaceId, id: file.id })
        : file.id,
    compare: fileOrder[sort === "workspace" ? "default" : sort],
    groupBy: grouped ? fileGroup : undefined,
    action: (file: FileListRow) =>
      file.workspaceId ? h.empty : fileActions(file, model, h),
    empty: emptyTitle
      ? empty(
          {
            title: emptyTitle,
            icon: outlineIcon(h, category.paths),
            ...(model.category === "all" &&
            !tagHidesCategory &&
            !model.relatedTo
              ? {
                  description: `Files can be up to ${fileUploadLimit / 1024 ** 2} MiB each.`,
                }
              : {}),
            action:
              model.relatedTo || tagHidesCategory
                ? button(
                    {
                      variant: "outline",
                      size: "sm",
                      onClick: model.relatedTo
                        ? Message.SelectedRelation({ id: null })
                        : Message.ClearedTagFilter(),
                      children: [
                        model.relatedTo
                          ? "Clear relationship filter"
                          : "Clear filter",
                      ],
                    },
                    h,
                  )
                : undefined,
          },
          h,
        )
      : h.empty,
  };
  const now = Date.now();
  const results = linkedCollection(
    {
      ...props,
      layout,
      link: (file) => fileLink(file, model, h, viewId, selection),
      rowAttributes,
      list: {
        description: (file) => fileMetadata(file, tagMap, h),
        loading:
          layout === "list" && loading && !files.length
            ? workspaceListSkeleton(h)
            : undefined,
      },
      table: {
        label: category.label,
        primary: { key: "name", label: "Name" },
        loading,
        columns: [
          ...(workspaces.length > 1
            ? [
                {
                  key: "workspace",
                  label: "Workspace",
                  cell: (file: FileListRow) =>
                    h.span([], [file.workspaceName ?? ""]),
                },
              ]
            : []),
          ...optionalColumns(grouped)
            .filter(
              ({ key }) => !model.collectionView.hiddenColumns.includes(key),
            )
            .map(({ key, label }) => ({
              key,
              label,
              cell: (file: StoredFile) =>
                key === "type"
                  ? h.span([], [fileTypes[fileType(file)].label])
                  : timestamp(file.updatedAt, now, h),
            })),
        ],
      },
    },
    h,
  );
  return h.section(
    [
      h.Class("workspace-list file-list"),
      h.AriaLabel("File list"),
      h.Inert(
        !isListVisible(model) ||
          (!!selection && !isWorkspaceSplit(model.layout)),
      ),
      h.Tabindex(-1),
      h.OnUnmount(Message.Unmounted()),
    ],
    [
      visuallyHiddenStatus(emptyTitle, h),
      loading && files.length
        ? h.p(
            [h.Role("status"), h.Class("workspace-header-progress")],
            ["Loading files…"],
          )
        : h.empty,
      showUnavailable
        ? alert(
            {
              message: `File sync unavailable for ${unavailable.join(", ")}.`,
              severity: "error",
              announcement: "status",
              action: button(
                {
                  variant: "outline",
                  size: "sm",
                  onClick: Message.Retried(),
                  children: ["Retry"],
                },
                h,
              ),
            },
            h,
          )
        : h.empty,
      h.div([h.Class("workspace-results")], [results]),
    ],
  );
};

const fileDetailActions = (model: Model, h: HtmlBuilder<Message>) => {
  const file = selectedFile(model);
  const id = model.selectedId;
  const draft = id ? model.documents[id] : undefined;
  const markdownToggle =
    id && draft && (file?.authored || changed(draft))
      ? button(
          {
            variant: "quiet",
            size: "icon-sm",
            ariaLabel: "Edit raw Markdown",
            attributes: [
              h.Title("Edit raw Markdown"),
              h.AriaPressed(String(model.editingRawMarkdown)),
            ],
            disabled: uploading(draft),
            onClick: Message.ToggledRawMarkdown({ id }),
            children: [outlineIcon(h, ["m9 6-6 6 6 6", "m15 6 6 6-6 6"])],
          },
          h,
        )
      : h.empty;
  return file
    ? [
        markdownToggle,
        ...(file.authored ? [] : [downloadLink(file, model.session, h)]),
        button(
          {
            variant: "ghost",
            size: "icon-sm",
            ariaLabel: "Delete file",
            dialogId: fileDeleteDialogId,
            attributes: [
              h.Id(fileDeleteButtonId),
              h.Title("Delete file"),
              h.AriaExpanded(model.deleteDialogOpen),
            ],
            disabled: model.request !== null,
            onClick: Message.RequestedDelete(),
            children: [outlineIcon(h, trashIconPaths)],
          },
          h,
        ),
      ]
    : [markdownToggle];
};

const fileLoadError = (model: Model, h: HtmlBuilder<Message>) =>
  alert(
    {
      message: model.error,
      severity: "error",
      announcement: "status",
      action:
        model.error && (!model.index || model.documentLoadFailed !== null)
          ? button(
              {
                variant: "outline",
                size: "sm",
                onClick: Message.Retried(),
                children: ["Retry"],
              },
              h,
            )
          : undefined,
    },
    h,
  );

export const detailView = Submodel.defineView<
  Model,
  Message,
  ItemDetailInputs & { navigation?: () => readonly Html[] }
>((model, inputs, h) =>
  fileDetail(
    model,
    sortedTags(model),
    inputs,
    h,
    screenHeader(
      {
        pane: "detail",
        navigation: inputs.navigation?.(),
        endControls: fileDetailActions(model, h),
        feedback: [fileLoadError(model, h)],
      },
      h,
    ),
    deleteFileDialog(model, h),
  ),
);

export const view = Submodel.defineView(function filesView(
  model: Model,
  inputs: ScreenSwitcherInputs & ItemDetailInputs & ViewInputs,
  h: HtmlBuilder<Message>,
) {
  const { screenSwitcher } = inputs;
  const tags = sortedTags(model);
  const split = isWorkspaceSplit(model.layout);
  const listVisible = isListVisible(model) && (split || !inputs.selection);
  const { category, categorySheet } = model;
  const drawerTriggerId = `${categorySheet.id}-button`;
  const { label } = fileCategories[category];
  const operation = model.request?.operation._tag;
  const loadStatus = inputs.scope.loading ? "Loading files…" : null;
  const detailActions = fileDetailActions(model, h);
  return workspace(
    {
      className: "tasks-workspace files-workspace",
      attributes: [h.Key("files-workspace"), h.OnMount(WatchWorkspaceWidth())],
      layout: split ? "split" : "stacked",
      header: screenHeader(
        {
          screenSwitcher,
          title: listVisible ? label : undefined,
          navigation: [
            ...(!listVisible
              ? [
                  screenHeaderBack(
                    {
                      href: inputs.viewId
                        ? savedViewPath(inputs.viewId)
                        : fileListPath(category),
                      label: inputs.viewId
                        ? "Back to saved view"
                        : `Back to ${category === "all" ? "all files" : label}`,
                    },
                    h,
                  ),
                ]
              : []),
            h.div(
              [h.Class("workspace-drawer-trigger")],
              [
                button(
                  {
                    variant: "ghost",
                    size: "icon-sm",
                    ariaLabel: fileNavigationLabel,
                    attributes: [
                      h.Id(drawerTriggerId),
                      h.AriaExpanded(categorySheet.isOpen),
                    ],
                    dialogId: categorySheet.id,
                    onClick: toCategorySheetMessage(
                      Dialog.Message.RequestedOpen(),
                    ),
                    children: [outlineIcon(h, ["M4 6h16M4 12h16M4 18h16"])],
                  },
                  h,
                ),
              ],
            ),
          ],
          viewControls: listVisible
            ? [
                ...((category !== "all" && !inputs.viewId) ||
                inputs.scope.workspaces.some(({ initial }) => initial)
                  ? [
                      fileFilters(model, inputs.scope, h),
                      inputs.relationFilter(),
                    ]
                  : []),
                CollectionView.control(
                  {
                    id: "file-collection-view",
                    model: model.collectionView,
                    toParent: (message) =>
                      Message.GotCollectionView({ message }),
                    sorts: [
                      { value: "default", label: "Date added" },
                      { value: "updated", label: "Updated" },
                      { value: "title", label: "Name" },
                    ],
                    groupLabel: "Group by file type",
                    columns: optionalColumns(model.collectionView.grouped),
                  },
                  h,
                ),
                inputs.savedViews(),
              ]
            : undefined,
          endControls: [
            workspaceLayoutButton(model.layout, Message.ToggledSplitView(), h),
            ...(split ? [] : detailActions),
          ],
          feedback: [
            visuallyHiddenStatus(loadStatus, h),
            h.p(
              [h.Role("status"), h.Class("workspace-header-progress")],
              operation === "Upload" ? ["Uploading file…"] : [],
            ),
            fileLoadError(model, h),
          ],
        },
        h,
      ),
      detailHeader:
        split && !inputs.selection
          ? screenHeader({ pane: "detail", endControls: detailActions }, h)
          : h.empty,
      sidebar: {
        switcher: screenSwitcher,
        content: fileNavigation(category, h),
      },
      hasSelection: model.selectedId !== null || !!inputs.selection,
      sheet: navigationDrawer(
        {
          model: categorySheet,
          triggerId: drawerTriggerId,
          title: fileNavigationLabel,
          content: fileNavigation(category, h),
          toParentMessage: toCategorySheetMessage,
        },
        h,
      ),
      dialog: inputs.selection ? h.empty : deleteFileDialog(model, h),
      list: fileList(model, tags, inputs, h),
      ...(inputs.scopedDetail
        ? { detail: inputs.scopedDetail() }
        : model.selectedId
          ? { detail: fileDetail(model, tags, inputs, h) }
          : {}),
    },
    h,
  );
});
