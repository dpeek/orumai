import {
  alert,
  button,
  buttonClassName,
  empty,
  Dialog,
  filesIconPaths,
  input,
  item,
  ItemActionMenu,
  itemGroup,
  navigationLinks,
  outlineIcon,
  Sheet,
  textarea,
  trashIconPaths,
  visuallyHiddenStatus,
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
import { cacheConfirmedImagePreview } from "./files-replica.ts";
import { filesAccountHeader } from "./files-sync-contract.ts";
import { filterChoice, filterMenu } from "./filter-menu.ts";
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
  creationTitleId,
  documentLoadFailed,
  fileActionMenu,
  fileActionsId,
  fileDeleteDialogId,
  fileType,
  filterOptionsId,
  isListVisible,
  matchesFileCategory,
  matchesFileFilter,
  Message,
  Session,
  sessionSignal,
  renameFileButtonId,
  selectedFile,
  tagPickerId,
  writingCreation,
  toActionMenuMessage,
  toCategorySheetMessage,
  toFilterPopoverMessage,
  toDeleteDialogMessage,
  type Model,
} from "./files.ts";
import { ItemId, type Tag } from "./items-contract.ts";
import { markdownEditor } from "./markdown-editor-contract.ts";
import { changed, uploading } from "./file-document-edits.ts";
import { tagProperty } from "./tag-picker-view.ts";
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

const FocusDetail = Mount.define("FocusFileDetail", {
  messages: [Message.FocusUpdated],
  execute: ({ element }) =>
    Effect.sync(() => {
      if (element instanceof HTMLElement)
        element.focus({ preventScroll: true });
      return Message.FocusUpdated();
    }),
});

const RenderPdf = Mount.define("RenderFilePdf", {
  args: { id: ItemId },
  messages: [Message.PreviewReady, Message.PreviewFailed],
  execute: ({ element, id }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(fileContentApi(id, "preview"), {
        cache: "no-store",
        signal,
      });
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
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            if (url) {
              element.removeAttribute("src");
              URL.revokeObjectURL(url);
            }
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
                  session.accountId,
                  file,
                  isCurrent,
                ).catch(() => null)
              : null;
          if (!isCurrent()) return null;
          let body = cached?.body;
          if (!body) {
            const response = await fetch(fileContentApi(id, "preview"), {
              cache: "no-store",
              headers: { [filesAccountHeader]: session.accountId },
              signal,
            });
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
              session.accountId,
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

const downloadIcon = (h: HtmlBuilder<Message>) =>
  outlineIcon(h, ["M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"]);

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
  document: { ...fileTypes.document, label: "Documents", empty: "No documents yet" },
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

const downloadLink = (file: StoredFile, h: HtmlBuilder<Message>) =>
  h.a(
    [
      h.Href(fileContentApi(file.id, "download")),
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
  const pending = model.request?.operation._tag === "Delete";
  const file = selectedFile(model);
  const stale = !!deletion && deletion.revision !== file?.revision;
  return Dialog.deleteConfirmation(
    {
      model: model.deleteDialog,
      title: "Delete file?",
      description: `“${deletion?.name ?? ""}” will be permanently deleted${file?.authored ? " along with its images" : ""}.`,
      confirmLabel: "Delete file",
      pending,
      disabled: stale,
      error: deletion?.completed
        ? null
        : stale
          ? "This file changed elsewhere. Close this dialog and review the latest version before deleting."
          : (deletion?.error ?? null),
      onConfirm: Message.ConfirmedDelete(),
      toParentMessage: toDeleteDialogMessage,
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
            h.Key(file.id),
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
  const key = tagPickerId(id);
  return h.div(
    [h.Class("task-property-strip")],
    [
      tagProperty(
        {
          id: key,
          picker: model.tagPicker?.popover.id === key ? model.tagPicker : null,
          tags,
          tagIds,
          item,
          disabled:
            !model.index || model.request?.operation._tag === "CreateDocument",
          creatingDisabled: model.request !== null,
          error: null,
          toPopoverMessage: (message) =>
            Message.GotTagPopoverMessage({ id, message }),
          toSearchMessage: (message) =>
            Message.GotTagSearchMessage({ id, message }),
        },
        h,
      ),
    ],
  );
};

const sortedTags = (model: Model) =>
  [...(model.index?.tags ?? [])].sort((left, right) =>
    left.name.localeCompare(right.name),
  );

export const createView = Submodel.defineView(
  (
    model: Model,
    initialFocus: readonly ChildAttribute[],
    h: HtmlBuilder<Message>,
  ) => {
    const { creation, request, index } = model;
    if (!creation) return h.empty;
    const submitting = request?.operation._tag === "CreateDocument";
    const loadError = index ? null : model.error;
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
                fileTags(model, creation, "document", sortedTags(model), h),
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
                message: creation.error ?? loadError,
                severity: "error",
                announcement: "status",
                action:
                  loadError && !request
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
            ),
            !index && !loadError
              ? h.p([h.Role("status")], ["Loading tags…"])
              : h.empty,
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
                      !index ||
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
  h: HtmlBuilder<Message>,
  header?: Html,
  dialog?: Html,
) => {
  const savedFile = selectedFile(model);
  const id = model.selectedId;
  const draft = id ? model.documents[id] : undefined;
  const file = savedFile ?? (draft && changed(draft) ? draft.saved.file : null);
  const detail = () => {
    if (!file) {
      const loading = model.request || (!model.index && !model.error);
      return h.p(model.error || loading ? [] : [h.Role("status")], [
        loading
          ? "Loading file…"
          : model.index
            ? "File not found."
            : "File details are unavailable.",
      ]);
    }
    return h.div(
      [h.Key(file.id), h.Class("file-detail-content")],
      [
        h.div(
          [h.Class("file-detail-heading")],
          [
            file.authored
              ? documentTitle(model, file, h)
              : uploadedFileTitle(model, file, h),
          ],
        ),
        file.authored
          ? h.empty
          : h.dl(
              [h.Class("file-properties")],
              [
                h.div(
                  [],
                  [h.dt([], ["Media type"]), h.dd([], [file.mediaType])],
                ),
                fileType(file) === "image"
                  ? h.empty
                  : h.div(
                      [],
                      [
                        h.dt([], ["Size"]),
                        h.dd(
                          [
                            h.Title(
                              `${new Intl.NumberFormat().format(file.size)} bytes`,
                            ),
                          ],
                          [fileSize(file.size)],
                        ),
                      ],
                    ),
              ],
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
          : file.previewType === "application/pdf"
            ? [
                h.div(
                  [
                    h.Class("file-preview"),
                    h.OnMount(RenderPdf({ id: file.id })),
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
                    h.Key(`${model.session.id}:${file.revision}`),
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
    );
  };
  return h.section(
    [
      h.Key(id ?? ""),
      h.Class("workspace-detail task-detail file-detail"),
      h.AriaLabel("File details"),
      h.Tabindex(-1),
      h.OnMount(FocusDetail()),
    ],
    [header ?? h.empty, detail(), dialog ?? h.empty],
  );
};

const fileFilters = (
  model: Model,
  tags: readonly Tag[],
  h: HtmlBuilder<Message>,
) =>
  filterMenu(
    {
      popover: model.filterPopover,
      category: model.tagOptionsOpen ? "tags" : null,
      categories: [{ id: "tags", label: "Tags" }],
      count: model.tagFilter === null ? 0 : 1,
      optionsId: filterOptionsId,
      options: () =>
        [{ id: null, name: "All tags" }, ...tags].map(({ id, name }) =>
          filterChoice(
            {
              key: id ?? "all",
              label: name,
              checked: model.tagFilter === id,
              message: Message.SelectedTagFilter({ value: id }),
              radioGroup: "file-tag-filter",
            },
            h,
          ),
        ),
      onOpen: (_, focusOptions) =>
        Message.OpenedTagFilterOptions({ focusOptions }),
      close: Message.ClosedTagFilterOptions(),
      clear: Message.ClearedTagFilter(),
      toPopoverMessage: toFilterPopoverMessage,
    },
    h,
  );

const fileRow = (
  file: StoredFile,
  model: Model,
  tagMap: ReadonlyMap<string, string>,
  h: HtmlBuilder<Message>,
) => {
  const type = fileType(file);
  const { label, paths } = fileTypes[type];
  const metadata = [
    ...(file.authored || type === "image"
      ? []
      : [h.span([], [fileSize(file.size)])]),
    ...file.tagIds.flatMap((id) => {
      const name = tagMap.get(id);
      return name ? [h.span([h.Key(id), h.Class("task-tag")], [name])] : [];
    }),
  ];
  const items = [
    {
      action: "open",
      label: "Open",
      icon: outlineIcon(h, filesIconPaths),
      disabled: false,
    },
    ...(file.authored
      ? []
      : [
          {
            action: "download" as const,
            label: "Download",
            icon: downloadIcon(h),
            disabled: false,
          },
        ]),
  ] as const;
  return item(
    {
      key: file.id,
      href: filePath(file.id, model.category),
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
      attributes: ItemActionMenu.rowAttributes(file.id, toActionMenuMessage, h),
      linkAttributes: [
        ...ItemActionMenu.rowLinkAttributes(
          fileActionsId,
          file.id,
          items,
          toActionMenuMessage,
          h,
        ),
        ...(model.selectedId === file.id ? [h.AriaCurrent("page")] : []),
      ],
      description: metadata.length
        ? h.div([h.Class("file-row-metadata")], metadata)
        : undefined,
      action: fileActionMenu.view(
        {
          model: model.actions,
          rowKey: file.id,
          label: `Actions for ${file.name}`,
          items,
          toParentMessage: toActionMenuMessage,
        },
        h,
      ),
    },
    h,
  );
};

const fileList = (
  model: Model,
  tags: readonly Tag[],
  h: HtmlBuilder<Message>,
) => {
  const files = (model.index?.files ?? []).filter((file) =>
    matchesFileFilter(file, model),
  );
  const tagMap = new Map(tags.map((tag) => [tag.id, tag.name]));
  const tagHidesCategory =
    model.tagFilter !== null &&
    files.length === 0 &&
    model.index?.files.some((file) =>
      matchesFileCategory(file, model.category),
    );
  const category = fileCategories[model.category];
  const emptyTitle =
    !model.index || files.length
      ? null
      : tagHidesCategory
        ? "No files match this tag"
        : category.empty;
  return h.section(
    [
      h.Class("workspace-list file-list"),
      h.AriaLabel("File list"),
      h.Inert(!isListVisible(model)),
      h.OnUnmount(Message.Unmounted()),
    ],
    [
      visuallyHiddenStatus(emptyTitle, h),
      h.div(
        [h.Class("workspace-results")],
        files.length
          ? [
              itemGroup(
                files.map((file) => fileRow(file, model, tagMap, h)),
                h,
              ),
            ]
          : emptyTitle
            ? [
                empty(
                  {
                    title: emptyTitle,
                    icon: outlineIcon(h, category.paths),
                    ...(model.category === "all" && !tagHidesCategory
                      ? {
                          description: `Files can be up to ${fileUploadLimit / 1024 ** 2} MiB each.`,
                        }
                      : {}),
                    action: tagHidesCategory
                      ? button(
                          {
                            variant: "outline",
                            size: "sm",
                            onClick: Message.ClearedTagFilter(),
                            children: ["Clear filter"],
                          },
                          h,
                        )
                      : undefined,
                  },
                  h,
                ),
              ]
            : !model.index && !model.error
              ? [workspaceListSkeleton(h)]
              : [],
      ),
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
        ...(file.authored ? [] : [downloadLink(file, h)]),
        button(
          {
            variant: "ghost",
            size: "icon-sm",
            ariaLabel: "Delete file",
            dialogId: fileDeleteDialogId,
            attributes: [h.Title("Delete file")],
            disabled: model.request !== null || model.deletion !== null,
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

export const detailView = Submodel.defineView<Model, Message>((model, h) =>
  fileDetail(
    model,
    sortedTags(model),
    h,
    screenHeader(
      {
        pane: "detail",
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
  { screenSwitcher }: ScreenSwitcherInputs,
  h: HtmlBuilder<Message>,
) {
  const tags = sortedTags(model);
  const split = isWorkspaceSplit(model.layout);
  const listVisible = isListVisible(model);
  const { category, categorySheet } = model;
  const { label } = fileCategories[category];
  const operation = model.request?.operation._tag;
  const loadStatus =
    operation === "Load"
      ? model.index
        ? "Refreshing files…"
        : "Loading files…"
      : !model.index && !model.error
        ? "Loading files…"
        : null;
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
                      href: fileListPath(category),
                      label: `Back to ${category === "all" ? "all files" : label}`,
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
                    dialogId: categorySheet.id,
                    onClick: toCategorySheetMessage(
                      Sheet.Message.RequestedOpen(),
                    ),
                    children: [outlineIcon(h, ["M4 6h16M4 12h16M4 18h16"])],
                  },
                  h,
                ),
              ],
            ),
          ],
          viewControls: listVisible ? [fileFilters(model, tags, h)] : undefined,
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
      detailHeader: split
        ? screenHeader({ pane: "detail", endControls: detailActions }, h)
        : h.empty,
      sidebar: {
        switcher: screenSwitcher,
        content: fileNavigation(category, h),
      },
      hasSelection: model.selectedId !== null,
      sheet: Sheet.sheet(
        {
          model: categorySheet,
          title: fileNavigationLabel,
          content: fileNavigation(category, h),
          toParentMessage: toCategorySheetMessage,
        },
        h,
      ),
      dialog: deleteFileDialog(model, h),
      list: fileList(model, tags, h),
      ...(model.selectedId ? { detail: fileDetail(model, tags, h) } : {}),
    },
    h,
  );
});
