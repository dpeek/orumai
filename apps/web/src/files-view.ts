import { Html as BrowserHtml } from "effect/ui/html";
import type { View } from "effect/ui";
import { attribute, applyAttributes } from "@orumai/ui/view-attributes";
import {
  filesIconPaths,
  trashIconPaths,
  alert,
  AlertDialog,
  buttonElement as button,
  buttonClassName,
  Combobox,
  detailHeader,
  detailProperties,
  dialogFooterClassName,
  field,
  inputClassName,
  outlineIcon,
  textareaClassName,
} from "@orumai/ui";
import { Effect, Schema, Stream } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { checkReplicaAccess } from "./browser-replica-caches.ts";
import { fileSize, renderPdf } from "./file-display.ts";
import { changed, Draft, uploading } from "./file-document-edits.ts";
import {
  imagePreviewLimit,
  matchesImagePreview,
  readCachedImagePreview,
} from "./file-image-preview-cache.ts";
import { cacheConfirmedImagePreview } from "./file-item-caches.ts";
import {
  documentMarkdownLimit,
  documentTitleLimit,
  fileContentApi,
  fileImagesApi,
  fileNameLimit,
  filePreviewRevisionHeader,
  FileIndex,
  FileRename,
  ImagePreviewType,
  StoredFile,
} from "./files-contract.ts";
import { FileSelection } from "./files-route.ts";
import {
  creationTitleId,
  createUploadInputId,
  documentLoadFailed,
  fileCacheScope,
  fileDeleteButtonId,
  fileDeleteDialogId,
  fileRequestHeaders,
  fileType,
  Message,
  Model,
  renameFileButtonId,
  selectedFile,
  Session,
  sessionSignal,
  tagPickerId,
  writingCreation,
} from "./files.ts";
import { itemDetail, type ItemDetailInputs } from "./item-detail.ts";
import { itemHref } from "./item-paths.ts";
import { workspaceItemKey } from "./item-reference-contract.ts";
import { ItemId, Tag } from "./items-contract.ts";
import { editorMediaUrl } from "./item-sync-contract.ts";
import { markdownEditor } from "./markdown-editor-contract.ts";
import { onScopeRevoked } from "./replica-scope.ts";
import {
  workspaceFileContentApi,
  type WorkspaceItemDetail,
} from "./search-contract.ts";
import { tagComboboxConfig } from "./tag-picker-view.ts";
import { screenHeader } from "./workspace.ts";

type ShellHtml = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const RenderPdf = Mount.make(
  "RenderFilePdf",
  { args: { id: ItemId, session: Session } },
  (element: HTMLDivElement, { id, session }) =>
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
);

const RenderImage = Mount.makeStream(
  "RenderFileImage",
  {
    args: {
      session: Session,
      id: ItemId,
      revision: ItemId,
      previewType: ImagePreviewType,
      size: StoredFile.fields.size,
      version: FileIndex.fields.version,
    },
  },
  (element: HTMLImageElement, { session, version, ...file }) => {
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
);

const Screen = UiSchema.TaggedEnum({
  ScopedSummary: {
    workspace: Schema.NullOr(Schema.String),
    description: Schema.NullOr(Schema.String),
    openHref: Schema.NullOr(Schema.String),
    downloadHref: Schema.NullOr(Schema.String),
  },
  Detail: {
    file: StoredFile,
    available: Schema.Boolean,
    draft: Schema.NullOr(Draft),
    rename: Model.fields.rename,
    busy: Schema.Boolean,
    deleting: Schema.Boolean,
    renaming: Schema.Boolean,
    saving: Schema.Boolean,
    raw: Schema.Boolean,
    previewFailed: Schema.Boolean,
    loadFailed: Schema.Boolean,
    session: Model.fields.session,
    version: Schema.NullOr(FileIndex.fields.version),
    tagPicker: Model.fields.tagPicker,
    tags: Schema.Array(Tag),
  },
  Actions: {
    file: Schema.NullOr(StoredFile),
    markdown: Schema.NullOr(
      Schema.Struct({
        id: ItemId,
        raw: Schema.Boolean,
        uploading: Schema.Boolean,
      }),
    ),
    session: Model.fields.session,
    busy: Schema.Boolean,
    deleteOpen: Schema.Boolean,
  },
  Delete: {
    deletion: Model.fields.deletion,
    open: Schema.Boolean,
    pending: Schema.Boolean,
    stale: Schema.Boolean,
  },
  Feedback: {
    error: Schema.String,
    retry: Schema.Boolean,
  },
  Create: {
    creation: Model.fields.creation,
    blocked: Schema.Boolean,
    busy: Schema.Boolean,
    submitting: Schema.Boolean,
    writing: Schema.Boolean,
  },
  Upload: {
    error: Schema.NullOr(Schema.String),
    blocked: Schema.Boolean,
    busy: Schema.Boolean,
    uploading: Schema.Boolean,
    selected: Schema.Boolean,
  },
});
const interactions = {
  Interacted: { message: Message },
  SelectedUpload: { selected: Schema.Boolean },
  SubmittedUpload: {},
  CanceledUpload: {},
};
const Event = UiSchema.TaggedEnum(interactions);
const ViewMessage = UiSchema.TaggedEnum({
  ...interactions,
  RestoreRenameFocus: {},
});
type H = Html.H<typeof ViewMessage.Type>;
type Detail = typeof Screen.cases.Detail.Type;
const interact = (message: Message) => Event.Interacted({ message });

const Editor = Html.customElement(markdownEditor);
const renameButton = Html.ref(renameFileButtonId, "button");
const Focus = Mount.make("FocusFileControl", {}, (node: HTMLElement) =>
  Effect.sync(() => {
    node.focus({ preventScroll: true });
    return Component.noop;
  }),
);

const cleanTitle = (value: string) => value.replace(/[\r\n]+/gu, " ");

const documentTitle = ({ file, draft }: Detail, h: H) => {
  if (!draft) return h.h2.children(file.name);
  const blur = interact(Message.BlurredDocument({ id: file.id }));
  return h.div.class("task-document-title file-document-title").children(
    h.h2.class("task-document-title-text").children(
      h.span
        .class("task-document-input")
        .attr("data-value", draft.title)
        .children(
          h.textarea
            .attrs({
              rows: "1",
              "aria-label": "Document title",
              maxlength: String(documentTitleLimit),
              placeholder: "Document title",
              "aria-invalid": draft.title.trim() ? "false" : "true",
            })
            .value(draft.title)
            .on("input", ({ value }) =>
              interact(
                Message.EditedDocument({
                  id: file.id,
                  field: "title",
                  value: cleanTitle(value),
                }),
              ),
            )
            .on("blur", blur)
            .on(
              "keydown",
              ({ key, composing }) =>
                key === "Enter" && !composing ? blur : undefined,
              { preventDefault: true },
            ),
        ),
    ),
    !draft.title.trim() &&
      h.p
        .class("task-title-error")
        .attr("role", "status")
        .children("Enter a document title."),
  );
};

const uploadedFileTitle = (
  { file, rename, busy, deleting, renaming }: Detail,
  h: H,
) => {
  if (rename?.id !== file.id)
    return h.div.class("file-name-heading").children(
      h.h2.children(file.name),
      button(h, {
        variant: "ghost",
        size: "icon-sm",
        props: { disabled: busy || deleting },
        onPress: interact(Message.OpenedRename()),
      })
        .ref(renameButton)
        .attrs({
          id: renameFileButtonId,
          title: "Rename file",
          "aria-label": "Rename file",
        })
        .children(
          outlineIcon(h, ["m4 16 11-11a2.8 2.8 0 0 1 4 4L8 20H4v-4zm9-9 4 4"]),
        ),
    );
  const errorId = "file-rename-error";
  return h.form
    .class("file-rename")
    .on("submit", interact(Message.SubmittedRename()), {
      preventDefault: "always",
    })
    .on(
      "keydown",
      ({ key }) =>
        key === "Escape" && !renaming
          ? interact(Message.CanceledRename())
          : undefined,
      { preventDefault: true },
    )
    .children(
      h.div.class("file-rename-controls").children(
        h.input
          .class(inputClassName)
          .attrs({
            "data-slot": "input",
            type: "text",
            "aria-label": "Filename",
            maxlength: String(fileNameLimit),
            readonly: renaming ? "" : undefined,
            spellcheck: "false",
            "aria-invalid":
              rename.error && !Schema.is(FileRename)(rename) ? "true" : "false",
            "aria-describedby": rename.error ? errorId : undefined,
          })
          .value(rename.name)
          .onMount(Focus())
          .on("input", ({ value }) =>
            interact(Message.EditedRename({ name: value })),
          ),
        button(h, {
          size: "sm",
          props: {
            type: "submit",
            disabled: busy || deleting,
            focusableWhenDisabled: renaming,
          },
        })
          .attr("aria-busy", renaming ? "true" : "false")
          .children(renaming ? "Saving…" : "Save"),
        button(h, {
          variant: "ghost",
          size: "sm",
          props: { disabled: renaming },
          onPress: interact(Message.CanceledRename()),
        }).children("Cancel"),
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
    );
};

const documentEditor = (screen: Detail, h: H) => {
  const { file, available, draft, raw, saving, loadFailed, session } = screen;
  if (!draft)
    return h.p
      .attr("role", "status")
      .children(
        loadFailed ? "Document body is unavailable." : "Loading document…",
      );
  const editMarkdown = (value: string) =>
    interact(Message.EditedDocument({ id: file.id, field: "markdown", value }));
  const blur = interact(Message.BlurredDocument({ id: file.id }));
  const excess = draft.markdown.length - documentMarkdownLimit;
  const limitErrorId = `file-markdown-limit-${file.id}`;
  const message = !available
    ? "This document is unavailable. Your edits are still here."
    : draft.latest
      ? "This document changed elsewhere. Your edits are still here."
      : draft.error;
  const pending =
    saving ||
    (changed(draft) &&
      (draft.timer || draft.queued) &&
      !message &&
      !uploading(draft) &&
      draft.title.trim() &&
      excess <= 0);
  return h.div.class("file-document-editor").children(
    raw
      ? h.div.class("file-markdown-source").children(
          h.textarea
            .class(textareaClassName)
            .attrs({
              "data-slot": "textarea",
              "aria-label": "Raw Markdown",
              rows: "14",
              spellcheck: "false",
              placeholder: "Write something…",
              "aria-invalid": excess > 0 ? "true" : "false",
              "aria-describedby": excess > 0 ? limitErrorId : undefined,
            })
            .value(draft.markdown)
            .on("input", ({ value }) => editMarkdown(value))
            .on("blur", blur),
          h.p
            .class("task-description-error")
            .attrs({ id: limitErrorId, role: "status" })
            .children(
              excess > 0
                ? `Remove ${excess.toLocaleString()} ${excess === 1 ? "character" : "characters"} to save. The Markdown limit is ${documentMarkdownLimit.toLocaleString()} characters.`
                : "",
            ),
        )
      : Editor(h)
          .value(draft.markdown)
          .label("Document body")
          .placeholder("Write something…")
          .limit(documentMarkdownLimit)
          .readOnly(false)
          .imageSource(session?.source ?? null)
          .imageCollection(fileImagesApi(file.id))
          .revision(draft.saved.file.revision)
          .inlineImageUploads(draft.uploads)
          .on("description-edited", editMarkdown)
          .on("description-blurred", blur)
          .on("description-image-pasted", (image) =>
            interact(
              Message.PickedDocumentImage({ documentId: file.id, ...image }),
            ),
          ),
    h.p
      .class("task-save-state")
      .attr("role", "status")
      .children(pending ? "Saving…" : ""),
    alert(
      {
        message,
        severity: "error",
        announcement: "status",
        action:
          message && available
            ? h.div.class("task-edit-recovery").children(
                button(h, {
                  variant: "outline",
                  size: "sm",
                  onPress: interact(Message.RetriedDocument({ id: file.id })),
                }).children(draft.latest ? "Apply my edits" : "Retry save"),
                draft.latest &&
                  button(h, {
                    variant: "ghost",
                    size: "sm",
                    onPress: interact(
                      Message.DiscardedDocumentEdits({ id: file.id }),
                    ),
                  }).children("Use saved values"),
              )
            : undefined,
      },
      h,
    ),
  );
};

const fileTags = ({ file, tagPicker, tags, version, busy }: Detail, h: H) => {
  const { id, tagIds } = file;
  const picker = tagPicker?.id === id ? tagPicker : null;
  return h.div.class("task-property-strip").children(
    Combobox(h, {
      key: id,
      props: {
        config: tagComboboxConfig({
          id: tagPickerId(id),
          open: picker !== null,
          query: picker?.query ?? "",
          tags,
          tagIds,
          item: file.authored ? "document" : "file",
          disabled: version === null,
          creatingDisabled: busy,
        }),
      },
      onEmit: {
        Opened: () => interact(Message.ChangedTagPicker({ id, open: true })),
        Closed: () => interact(Message.ChangedTagPicker({ id, open: false })),
        Queried: ({ query }) =>
          interact(Message.QueriedTagPicker({ id, query })),
        Picked: ({ value }) => interact(Message.PickedTagOption({ id, value })),
      },
    }),
  );
};

const preview = (
  { file, session, version, available, previewFailed }: Detail,
  h: H,
) => {
  if (previewFailed || !session) return undefined;
  const { id, revision, size, previewType } = file;
  if (previewType === "application/pdf")
    return h.div
      .class("file-preview")
      .key(revision)
      .onMount(RenderPdf({ id, session }).pipe(Mount.map(interact)))
      .children(h.p.attr("role", "status").children("Loading PDF preview…"));
  if (
    version !== null &&
    available &&
    !file.authored &&
    Schema.is(ImagePreviewType)(previewType)
  )
    return h.img
      .key(revision)
      .class("file-preview-image")
      .attr("alt", file.name)
      .onMount(
        RenderImage({ session, id, revision, previewType, size, version }).pipe(
          Mount.map(interact),
        ),
      );
  return undefined;
};

const detail = (screen: Detail, h: H) => {
  const { file, available, previewFailed } = screen;
  return h.div.class("file-view-content").children(
    detailHeader(
      {
        title: file.authored ? documentTitle(screen, h) : uploadedFileTitle(screen, h),
        actions: [],
      },
      h,
    ),
    !file.authored &&
      detailProperties(
        [
          { label: "Media type", value: file.mediaType },
          ...(fileType(file) === "image"
            ? []
            : [
                {
                  label: "Size",
                  value: h.span
                    .attr(
                      "title",
                      `${new Intl.NumberFormat().format(file.size)} bytes`,
                    )
                    .children(fileSize(file.size)),
                },
              ]),
        ],
        h,
      ),
    available && fileTags(screen, h),
    alert(
      {
        message: previewFailed ? "Could not preview this file." : null,
        severity: "error",
        announcement: "status",
      },
      h,
    ),
    file.authored && documentEditor(screen, h),
    preview(screen, h),
  );
};

const scopedSummary = (
  {
    workspace,
    description,
    openHref,
    downloadHref,
  }: typeof Screen.cases.ScopedSummary.Type,
  h: H,
) =>
  h.div
    .class("file-view-content")
    .children(
      h.p
        .class("workspace-item-label")
        .attr("title", "File")
        .children(outlineIcon(h, filesIconPaths), workspace),
      description && h.p.children(description),
      openHref &&
        h.p.children(h.a.attr("href", openHref).children("Open item")),
      downloadHref &&
        h.p.children(
          h.a
            .attrs({ href: downloadHref, download: "" })
            .children("Download file"),
        ),
    );

export const downloadIconPaths = ["M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"];

const actions = (
  {
    file,
    markdown,
    session,
    busy,
    deleteOpen,
  }: typeof Screen.cases.Actions.Type,
  h: H,
) =>
  h.div.class("file-view-content").children(
    markdown &&
      button(h, {
        variant: "quiet",
        size: "icon-sm",
        props: { disabled: markdown.uploading },
        onPress: interact(Message.ToggledRawMarkdown({ id: markdown.id })),
      })
        .attrs({
          title: "Edit raw Markdown",
          "aria-label": "Edit raw Markdown",
          "aria-pressed": markdown.raw ? "true" : "false",
        })
        .children(outlineIcon(h, ["m9 6-6 6 6", "m15 6 6 6-6 6"])),
    file &&
      !file.authored &&
      h.a
        .class(buttonClassName({ variant: "ghost", size: "icon-sm" }))
        .attrs({
          href: editorMediaUrl(
            fileContentApi(file.id, "download"),
            session?.source,
          ),
          download: file.name,
          "data-slot": "button",
          "aria-label": `Download ${file.name}`,
          title: `Download ${file.name}`,
        })
        .children(outlineIcon(h, downloadIconPaths)),
    file &&
      button(h, {
        variant: "ghost",
        size: "icon-sm",
        props: { disabled: busy },
        onPress: interact(Message.RequestedDelete()),
      })
        .attrs({
          id: fileDeleteButtonId,
          title: "Delete file",
          "aria-label": "Delete file",
          "aria-haspopup": "dialog",
          "aria-controls": deleteOpen ? fileDeleteDialogId : undefined,
          "aria-expanded": deleteOpen ? "true" : "false",
        })
        .children(outlineIcon(h, trashIconPaths)),
  );

const deleteDialog = (
  { deletion, open, pending, stale }: typeof Screen.cases.Delete.Type,
  h: H,
) =>
  AlertDialog(h, {
    props: {
      config: {
        id: fileDeleteDialogId,
        triggerId: fileDeleteButtonId,
        open,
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
      },
    },
    onEmit: {
      Dismissed: () => interact(Message.DismissedDeleteDialog()),
      Confirmed: () => interact(Message.ConfirmedDelete()),
      Closed: () => interact(Message.ClosedDeleteDialog()),
    },
  });

const feedback = ({ error, retry }: typeof Screen.cases.Feedback.Type, h: H) =>
  alert(
    {
      message: error,
      severity: "error",
      announcement: "status",
      action: retry
        ? button(h, {
            variant: "outline",
            size: "sm",
            onPress: interact(Message.Retried()),
          }).children("Retry")
        : undefined,
    },
    h,
  );

const create = (
  {
    creation,
    blocked,
    busy,
    submitting,
    writing,
  }: typeof Screen.cases.Create.Type,
  h: H,
) => {
  if (!creation) return h.div;
  const submit = interact(Message.CreatedDocument());
  return h.form
    .class("task-create-form")
    .on("submit", submit, { preventDefault: "always" })
    .children(
      h.div.class("task-editor task-create-body").children(
        h.div.class("task-document-header").children(
          h.div.class("task-document-title-text").children(
            h.span
              .class("task-document-input")
              .attr("data-value", creation.title)
              .children(
                h.textarea
                  .attrs({
                    id: creationTitleId,
                    rows: "1",
                    "aria-label": "Document title",
                    maxlength: String(documentTitleLimit),
                    placeholder: "New document",
                    readonly: submitting ? "" : undefined,
                    required: "",
                    autofocus: "",
                  })
                  .value(creation.title)
                  .on("input", ({ value }) =>
                    interact(
                      Message.EditedCreation({
                        field: "title",
                        value: cleanTitle(value),
                      }),
                    ),
                  )
                  .on(
                    "keydown",
                    ({ key, composing }) =>
                      key === "Enter" && !composing ? submit : undefined,
                    { preventDefault: true },
                  ),
              ),
          ),
        ),
        Editor(h)
          .value(creation.markdown)
          .label("Document body")
          .placeholder("Write something…")
          .limit(documentMarkdownLimit)
          .readOnly(submitting)
          .on("description-edited", (value) =>
            interact(Message.EditedCreation({ field: "markdown", value })),
          ),
        alert(
          {
            message: creation.error,
            severity: "error",
            announcement: "status",
          },
          h,
        ),
      ),
      h.div.class("task-create-footer").children(
        h.div
          .class(dialogFooterClassName)
          .attr("data-slot", "dialog-footer")
          .children(
            button(h, {
              variant: "outline",
              size: "sm",
              props: { disabled: writing },
              onPress: interact(Message.ClosedCreate()),
            }).children("Cancel"),
            button(h, {
              size: "sm",
              props: {
                type: "submit",
                focusableWhenDisabled: submitting,
                disabled:
                  busy ||
                  blocked ||
                  !creation.title.trim() ||
                  creation.markdown.length > documentMarkdownLimit,
              },
            }).children(submitting ? "Creating…" : "Create document"),
          ),
      ),
    );
};

const upload = (
  {
    blocked,
    busy,
    uploading,
    selected,
    error,
  }: typeof Screen.cases.Upload.Type,
  h: H,
) =>
  h.form.on("submit", Event.SubmittedUpload(), { preventDefault: "always" }).children(
    field(
      "File",
      h.input
        .class(inputClassName)
        .attrs({
          id: createUploadInputId,
          type: "file",
          "data-slot": "input",
          autofocus: "",
        })
        .disabled(blocked || busy)
        .on("change", ({ files }) => Event.SelectedUpload({ selected: files.length > 0 })),
      h,
    ),
    alert({ message: error, severity: "error", announcement: "alert" }, h),
    h.div
      .class(dialogFooterClassName)
      .attr("data-slot", "dialog-footer")
      .children(
        button(h, {
          variant: "outline",
          props: { disabled: busy },
          onPress: Event.CanceledUpload(),
        }).children("Cancel"),
        button(h, {
          props: {
            type: "submit",
            disabled: blocked || busy || !selected,
            focusableWhenDisabled: uploading,
          },
        })
          .attr("aria-busy", uploading ? "true" : "false")
          .children(uploading ? "Uploading…" : "Upload file"),
      ),
      alert({ message: error, severity: "error", announcement: "alert" }, h),
      h.div
        .class(dialogFooterClassName)
        .attr("data-slot", "dialog-footer")
        .children(
          button(h, {
            variant: "outline",
            props: { disabled: busy },
            onPress: Event.CanceledUpload(),
          }).children("Cancel"),
          button(h, {
            props: {
              type: "submit",
              disabled: blocked || busy || !selected,
              focusableWhenDisabled: uploading,
            },
          })
            .attr("aria-busy", uploading ? "true" : "false")
            .children(uploading ? "Uploading…" : "Upload file"),
        ),
    );

const FileView = Html.component({
  name: "FileView",
  props: Schema.Struct({ screen: Schema.NullOr(Screen) }),
  model: Schema.Void,
  message: ViewMessage,
  events: Event,
}).make({
  init: () => undefined,
  onPropsChange: ({ screen }, previous) =>
    screen?._tag === "Detail" &&
    previous.screen?._tag === "Detail" &&
    previous.screen.rename?.id === screen.file.id &&
    !screen.rename
      ? ViewMessage.RestoreRenameFocus()
      : undefined,
  update: {
    Interacted: ($, event) => $.emit(event),
    SelectedUpload: ($, event) => $.emit(event),
    SubmittedUpload: ($, event) => $.emit(event),
    CanceledUpload: ($, event) => $.emit(event),
    RestoreRenameFocus: ($) =>
      $.run(
        Command.asNoop(
          HtmlCommand.Focus.make({
            ref: renameButton,
            options: { preventScroll: true },
          }),
        ),
      ),
  },
  view: (h) =>
    h.props.screen
      ? Screen.match(h.props.screen, {
          ScopedSummary: (screen) => scopedSummary(screen, h),
          Detail: (screen) => detail(screen, h),
          Actions: (screen) => actions(screen, h),
          Delete: (screen) => deleteDialog(screen, h),
          Feedback: (screen) => feedback(screen, h),
          Create: (screen) => create(screen, h),
          Upload: (screen) => upload(screen, h),
        })
      : h.div,
});

const hosted = <Parent>(
  screen: typeof Screen.Type,
  h: HtmlBuilder<Parent>,
  emit: (message: Message) => NoInfer<Parent>,
  key: string = screen._tag,
) => {
  return applyAttributes(h.div, [
    attribute("class", "file-view-host"),
  ]).children(
    FileView(h, {
      key: key,
      props: { screen: screen },
      onEmit: (event) =>
        event._tag === "Interacted" ? emit(event.message) : undefined,
    }),
  );
};

export const scopedFileSummary = <Parent>(
  { item, initial, description, downloadable }: WorkspaceItemDetail,
  showWorkspace: boolean,
  h: HtmlBuilder<Parent>,
) => {
  return applyAttributes(h.div, [
    attribute("class", "file-view-host"),
  ]).children(
    FileView(h, {
      key: workspaceItemKey(item),
      props: {
        screen: Screen.ScopedSummary({
          workspace: showWorkspace || !initial ? item.workspaceName : null,
          description,
          openHref: initial ? itemHref(item) : null,
          downloadHref:
            !initial && downloadable
              ? workspaceFileContentApi(item.workspaceId, item.id)
              : null,
        }),
      },
    }),
  );
};

export const sortedTags = (model: Model) =>
  [...(model.index?.tags ?? [])].sort((left, right) =>
    left.name.localeCompare(right.name),
  );

export const createView = (
  model: Model,
  { blocked }: { blocked: boolean },
  h: HtmlBuilder<Message>,
) =>
  model.creation
    ? hosted(
        Screen.Create({
          creation: model.creation,
          blocked,
          busy: model.request !== null,
          submitting: model.request?.operation._tag === "CreateDocument",
          writing: writingCreation(model),
        }),
        h,
        (message) => message,
        model.creation.id,
      )
    : null;

export const uploadView = <Parent>(
  key: string,
  props: Omit<typeof Screen.cases.Upload.Type, "_tag">,
  events: {
    selected: (selected: boolean) => NoInfer<Parent>;
    submitted: () => NoInfer<Parent>;
    canceled: () => NoInfer<Parent>;
  },
  h: HtmlBuilder<Parent>,
) => {
  return applyAttributes(h.div, [
    attribute("class", "file-view-host"),
  ]).children(
    FileView(h, {
      key: key,
      props: { screen: Screen.Upload(props) },
      onEmit: {
        Interacted: () => undefined,
        SelectedUpload: ({ selected }) => events.selected(selected),
        SubmittedUpload: () => events.submitted(),
        CanceledUpload: () => events.canceled(),
      },
    }),
  );
};

const selectionKey = (selection: FileSelection, model: Model) =>
  JSON.stringify([
    selection,
    model.session?.id,
    model.session && fileCacheScope(model.session),
  ]);

export const fileDetail = (
  selection: FileSelection,
  model: Model,
  { related }: ItemDetailInputs,
  h: HtmlBuilder<Message>,
  header?: ShellHtml,
  dialog?: ShellHtml,
) => {
  const id = selection.id;
  const selected = model.selectedId === id;
  const savedFile = selected ? selectedFile(model) : null;
  const draft = selected ? model.documents[id] : undefined;
  const file = savedFile ?? (draft && changed(draft) ? draft.saved.file : null);
  const loading = !selected || model.request || (!model.index && !model.error);
  const body = file
    ? {
        related: savedFile ? related : null,
        sections: [
          hosted(
            Screen.Detail({
              file,
              available: savedFile !== null,
              draft: draft ?? null,
              rename: model.rename,
              busy: model.request !== null,
              deleting: model.deletion !== null,
              renaming: model.request?.operation._tag === "Rename",
              saving:
                model.request?.operation._tag === "SaveDocument" &&
                model.request.operation.id === id,
              raw: model.editingRawMarkdown,
              previewFailed: model.previewFailed,
              loadFailed: documentLoadFailed(model, file),
              session: model.session,
              version: model.index?.version ?? null,
              tagPicker: model.tagPicker,
              tags: sortedTags(model),
            }),
            h,
            (message) => message,
            selectionKey(selection, model),
          ),
        ],
      }
    : {
        status: h.p
          .attr("role", model.error || loading ? undefined : "status")
          .children([
            loading
              ? "Loading file…"
              : model.index
                ? "File not found."
                : "File details are unavailable.",
          ]),
      };
  return itemDetail({ id, kind: "file", header, body, dialog }, h);
};

export const fileDetailActions = (model: Model, h: HtmlBuilder<Message>) => {
  const file = selectedFile(model);
  const id = model.selectedId;
  const draft = id ? model.documents[id] : undefined;
  return hosted(
    Screen.Actions({
      file,
      markdown:
        id && draft && (file?.authored || changed(draft))
          ? { id, raw: model.editingRawMarkdown, uploading: uploading(draft) }
          : null,
      session: model.session,
      busy: model.request !== null,
      deleteOpen: model.deleteDialogOpen,
    }),
    h,
    (message) => message,
  );
};

export const deleteFileDialog = (model: Model, h: HtmlBuilder<Message>) => {
  const { deletion } = model;
  const file = selectedFile(model);
  return hosted(
    Screen.Delete({
      deletion,
      open: model.deleteDialogOpen,
      pending:
        model.request?.operation._tag === "Delete" ||
        deletion?.completed === true,
      stale:
        !!deletion &&
        (deletion.id !== file?.id || deletion.revision !== file.revision),
    }),
    h,
    (message) => message,
  );
};

export const fileLoadError = (model: Model, h: HtmlBuilder<Message>) =>
  model.error
    ? hosted(
        Screen.Feedback({
          error: model.error,
          retry: !model.index || model.documentLoadFailed !== null,
        }),
        h,
        (message) => message,
      )
    : null;

export const detailView = (
  model: Model,
  inputs: ItemDetailInputs & {
    selection: FileSelection;
    navigation?: () => readonly ShellHtml[];
  },
  h: HtmlBuilder<Message>,
) =>
  fileDetail(
    inputs.selection,
    model,
    inputs,
    h,
    screenHeader(
      {
        pane: "detail",
        navigation: inputs.navigation?.(),
        endControls: [fileDetailActions(model, h)],
        feedback: [fileLoadError(model, h)],
      },
      h,
    ),
    deleteFileDialog(model, h),
  );
