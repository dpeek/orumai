import { checkReplicaAccess } from "./browser-replica-caches.ts";
import {
  alert,
  alertDialog,
  button,
  buttonClassName,
  detailHeader,
  detailProperties,
  Dialog,
  empty,
  input,
  outlineIcon,
  textarea,
  trashIconPaths,
} from "@orumai/ui";
import { Effect, Option, Schema, Stream } from "effect";
import { Mount, Submodel } from "foldkit";
import type { ChildAttribute, Html, HtmlBuilder } from "foldkit/html";
import { fileSize, renderPdf } from "./file-display.ts";
import {
  imagePreviewLimit,
  matchesImagePreview,
  readCachedImagePreview,
} from "./file-image-preview-cache.ts";
import { onScopeRevoked } from "./replica-scope.ts";
import { cacheConfirmedImagePreview } from "./file-item-caches.ts";
import {
  documentMarkdownLimit,
  documentTitleLimit,
  fileContentApi,
  fileImagesApi,
  fileNameLimit,
  filePreviewRevisionHeader,
  FileIndex,
  ImagePreviewType,
  FileRename,
  fileUploadLimit,
  StoredFile,
} from "./files-contract.ts";
import {
  creationTitleId,
  documentLoadFailed,
  fileDeleteButtonId,
  fileDeleteDialogId,
  fileType,
  Message,
  Session,
  sessionSignal,
  fileCacheScope,
  fileRequestHeaders,
  renameFileButtonId,
  selectedFile,
  tagPickerId,
  writingCreation,
  type Model,
} from "./files.ts";
import { ItemId, type Tag } from "./items-contract.ts";
import { editorMediaUrl } from "./item-sync-contract.ts";
import {
  FocusDetail,
  itemDetail,
  itemPropertyStrip,
  type ItemDetailInputs,
} from "./item-detail.ts";
import { markdownEditor } from "./markdown-editor-contract.ts";
import { changed, uploading } from "./file-document-edits.ts";
import { tagCombobox } from "./tag-picker-view.ts";
import { screenHeader } from "./workspace.ts";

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

export const downloadIconPaths = ["M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"];
const downloadIcon = (h: HtmlBuilder<Message>) =>
  outlineIcon(h, downloadIconPaths);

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

export const deleteFileDialog = (model: Model, h: HtmlBuilder<Message>) => {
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

export const sortedTags = (model: Model) =>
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

export const fileDetail = (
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

export const fileDetailActions = (model: Model, h: HtmlBuilder<Message>) => {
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

export const fileLoadError = (model: Model, h: HtmlBuilder<Message>) =>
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
