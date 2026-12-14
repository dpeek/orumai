import {
  alert,
  alertDialog,
  button,
  dialogFooter,
  dialogFormClassName,
  editIconPaths,
  field,
  input,
  item,
  ItemActionMenu,
  itemGroup,
  modalDialog,
  outlineIcon,
  spinner,
  trashIconPaths,
  visuallyHiddenStatus,
} from "@orumai/ui";
import { Effect, Schema } from "effect";
import { Command, Render, Submodel, Update } from "foldkit";
import type { Attribute, ChildAttribute, HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import { refreshItems } from "./item-replica.ts";
import {
  type ItemIndex,
  itemsAccountHeader,
  itemsFallbackHeader,
  itemVersionOf,
} from "./item-sync-contract.ts";
import {
  compareTags,
  itemTagCatalog,
  itemTagCatalogComplete,
} from "./item-tag-catalog.ts";
import {
  ItemId,
  normalizeTagName,
  Tag,
  tagApi,
  TagName,
  tagNameKey,
  tagNameLimit,
  tagPath,
  tagsApi,
} from "./items-contract.ts";

const Tags = Schema.Array(Tag);
const ConfirmedEdit = Schema.Struct({
  id: ItemId,
  name: Schema.NullOr(TagName),
  itemVersion: Schema.NullOr(Schema.Natural),
});
const Operation = Schema.Union([
  Schema.TaggedStruct("Load", {}),
  Schema.TaggedStruct("Create", { name: TagName }),
  Schema.TaggedStruct("Rename", { id: ItemId, name: TagName }),
  Schema.TaggedStruct("Delete", { id: ItemId }),
]);
type Operation = typeof Operation.Type;
const DialogAction = Schema.Union([
  Schema.TaggedStruct("Rename", { tag: Tag, name: Schema.String }),
  Schema.TaggedStruct("Delete", { tag: Tag }),
]);
type DialogAction = typeof DialogAction.Type;
const createNameId = "settings-tag-name";
const renameDialogId = "settings-tag-dialog";
const renameErrorId = "settings-tag-name-error";
const menuId = "settings-tag-actions";
const menu = ItemActionMenu.create<DialogAction["_tag"]>();
const rowTriggerId = (id: string) => ItemActionMenu.triggerId(menuId, id);

export const Model = Schema.Struct({
  fallback: Schema.NullOr(Tags),
  pending: Schema.Array(ConfirmedEdit),
  name: Schema.String,
  menu: ItemActionMenu.Model,
  actionOpen: Schema.Boolean,
  deleteFocusId: Schema.NullOr(Schema.String),
  action: Schema.NullOr(DialogAction),
  request: Schema.NullOr(Schema.Struct({ id: ItemId, operation: Operation })),
  error: Schema.NullOr(Schema.String),
  status: Schema.String,
});
type Model = typeof Model.Type;

export const initial: Model = {
  fallback: null,
  pending: [],
  name: "",
  menu: ItemActionMenu.init(menuId),
  actionOpen: false,
  deleteFocusId: null,
  action: null,
  request: null,
  error: null,
  status: "",
};

export const Message = defineMessageUnion({
  Requested: {},
  Left: {},
  Source: {},
  ChangedName: { name: Schema.String },
  SubmittedCreate: {},
  GotMenu: { message: ItemActionMenu.Message },
  ChangedRename: { name: Schema.String },
  SubmittedAction: {},
  DismissedAction: {},
  ClosedAction: {},
  Loaded: { request: ItemId, tags: Tags },
  Saved: {
    request: ItemId,
    tag: Tag,
    itemVersion: Schema.NullOr(Schema.Natural),
  },
  Deleted: { request: ItemId, itemVersion: Schema.NullOr(Schema.Natural) },
  Failed: { request: ItemId, error: Schema.String },
  SessionExpired: { request: ItemId },
  Focused: {},
});
type Message = typeof Message.Type;
const OutMessage = defineMessageUnion({ SessionExpired: {} });
type OutMessage = typeof OutMessage.Type;
type Result = Update.ReturnWithOutMessage<Model, Message, OutMessage>;

const toMenuMessage = (message: ItemActionMenu.Message) =>
  Message.GotMenu({ message });

const FocusTagSettings = Command.define("FocusTagSettings", {
  args: { id: Schema.String, recover: Schema.Boolean },
  messages: [Message.Focused],
  execute: ({ id, recover }) =>
    Render.afterCommit.pipe(
      Effect.andThen(
        Effect.sync(() => {
          if (!recover || document.activeElement === document.body)
            document.getElementById(id)?.focus();
          return Message.Focused();
        }),
      ),
    ),
});

const closeAction = (
  model: Model,
  deleteFocusId: string | null = null,
): Result => ({
  model: { ...model, actionOpen: false, deleteFocusId },
});

const loadError = "Could not load tags. Try again.";
const Request = Command.define("RequestTagSettings", {
  args: { accountId: Schema.String, request: ItemId, operation: Operation },
  messages: [
    Message.Loaded,
    Message.Saved,
    Message.Deleted,
    Message.Failed,
    Message.SessionExpired,
  ],
  execute: ({ accountId, request, operation }) => {
    const failed = Message.Failed({
      request,
      error: "Could not save the tag. Try again.",
    });
    return Effect.tryPromise(async (signal) => {
      const response = await fetch(
        "id" in operation ? tagApi(operation.id) : tagsApi,
        {
          signal,
          cache: "no-store",
          method: {
            Load: "GET",
            Create: "POST",
            Rename: "PUT",
            Delete: "DELETE",
          }[operation._tag],
          headers: {
            [itemsAccountHeader]: accountId,
            ...(operation._tag === "Load"
              ? { [itemsFallbackHeader]: "1" }
              : { "x-effect-auth-csrf": "1" }),
            ...("name" in operation
              ? { "content-type": "application/json" }
              : {}),
          },
          ...("name" in operation
            ? { body: JSON.stringify({ name: operation.name }) }
            : {}),
        },
      );
      if (response.status === 401 || response.status === 403)
        return Message.SessionExpired({ request });
      if (operation._tag !== "Load" && (response.ok || response.status === 404))
        refreshItems(accountId);
      if (
        operation._tag === "Delete" &&
        (response.ok || response.status === 404)
      )
        return Message.Deleted({
          request,
          itemVersion: itemVersionOf(response),
        });
      if (operation._tag === "Rename" && response.status === 409)
        return Message.Failed({
          request,
          error: "A tag with this name already exists.",
        });
      if (operation._tag === "Rename" && response.status === 404)
        return Message.Failed({
          request,
          error: "This tag was deleted. Reopen Tags to refresh the list.",
        });
      if (!response.ok) throw new Error("Tag request failed");
      const body: unknown = await response.json();
      return operation._tag === "Load"
        ? Message.Loaded({
            request,
            tags: Schema.decodeUnknownSync(Tags)(body),
          })
        : Message.Saved({
            request,
            itemVersion: itemVersionOf(response),
            tag: Schema.decodeUnknownSync(Tag)(body),
          });
    }).pipe(
      Effect.orElseSucceed(() => {
        switch (operation._tag) {
          case "Load":
            return Message.Failed({
              request,
              error: loadError,
            });
          case "Delete":
            return Message.Failed({
              request,
              error: "Could not delete the tag. Try again.",
            });
          default:
            return failed;
        }
      }),
    );
  },
});

type Source = {
  accountId: string;
  index: ItemIndex | null;
  visible: boolean;
  failed: boolean;
};

const isPending = (edit: typeof ConfirmedEdit.Type, index: ItemIndex) => {
  if (edit.itemVersion !== null) return edit.itemVersion > index.version;
  // A legacy worker provides no cursor. Wait for the item to agree.
  const tag = index.items.find(
    ({ kind, id }) => kind === "tag" && id === edit.id,
  );
  return (tag?.title ?? null) !== edit.name;
};

export const tagsFor = (model: Model, index: ItemIndex | null) => {
  const tags =
    model.fallback ??
    (index && itemTagCatalogComplete(index) ? itemTagCatalog(index) : null);
  if (!tags || !model.pending.length) return tags;
  const byId = new Map(tags.map((tag) => [tag.id, tag]));
  for (const edit of model.pending) {
    if (!model.fallback && index && !isPending(edit, index)) continue;
    if (edit.name === null) byId.delete(edit.id);
    else byId.set(edit.id, { id: edit.id, name: edit.name });
  }
  return [...byId.values()].sort(compareTags);
};

const start = (
  model: Model,
  accountId: string,
  operation: Operation,
): Result => {
  if (model.request) return { model };
  const id = crypto.randomUUID();
  return {
    model: { ...model, request: { id, operation }, error: null, status: "" },
    commands: [Request({ accountId, request: id, operation })],
  };
};

const receive = (
  model: Model,
  { failed, index, accountId }: Source,
): Result => {
  if (failed || (index && !itemTagCatalogComplete(index)))
    return start(model, accountId, { _tag: "Load" });
  if (!index) return { model };
  const loading = model.request?.operation._tag === "Load";
  return {
    model: {
      ...model,
      fallback: null,
      request: loading ? null : model.request,
      error: loading || model.error === loadError ? null : model.error,
      pending: model.pending.filter((edit) => isPending(edit, index)),
    },
  };
};

const confirm = (
  model: Model,
  index: ItemIndex | null,
  edit: typeof ConfirmedEdit.Type,
) => {
  const pending = model.pending.filter(({ id }) => id !== edit.id);
  if (
    model.fallback ||
    !index ||
    !itemTagCatalogComplete(index) ||
    isPending(edit, index)
  )
    pending.push(edit);
  return pending;
};

const save = (
  model: Model,
  source: Source,
  inputName: string,
  id?: string,
): Result => {
  const name = normalizeTagName(inputName);
  if (!Schema.is(TagName)(name))
    return {
      model: {
        ...model,
        error: name
          ? `Use ${tagNameLimit} characters or fewer.`
          : "Enter a tag name.",
      },
    };
  if (
    tagsFor(model, source.index)?.some(
      (tag) => tag.id !== id && tagNameKey(tag.name) === tagNameKey(name),
    )
  )
    return {
      model: { ...model, error: "A tag with this name already exists." },
    };
  return start(
    model,
    source.accountId,
    id ? { _tag: "Rename", id, name } : { _tag: "Create", name },
  );
};

export const update = (
  model: Model,
  message: Message,
  source: Source,
): Result => {
  const { visible, index } = source;
  if ("request" in message && message.request !== model.request?.id)
    return { model };
  const result = Message.match<Result>(message, {
    Requested: () =>
      model.request
        ? { model }
        : receive(
            {
              ...model,
              menu: ItemActionMenu.init(menuId),
              action: null,
              actionOpen: false,
              deleteFocusId: null,
              error: null,
              status: "",
            },
            source,
          ),
    Source: () => receive(model, source),
    Left: () => ({
      model: {
        ...model,
        action: null,
        actionOpen: false,
        deleteFocusId: null,
      },
    }),
    ChangedName: ({ name }) => ({
      model: { ...model, name, error: null, status: "" },
    }),
    SubmittedCreate: () =>
      model.request || model.action || !tagsFor(model, index)
        ? { model }
        : save(model, source, model.name),
    GotMenu: ({ message }) => {
      if (!("key" in message)) return { model };
      const tag = tagsFor(model, index)?.find(({ id }) => id === message.key);
      if (!tag) return { model };
      const result = menu.update(model.menu, message);
      const next = { ...model, menu: result.model };
      const commands = Command.mapMessages(result.commands, toMenuMessage);
      const selected = result.outMessage;
      if (selected && !model.request && !model.action) {
        const action: DialogAction =
          selected.action === "Rename"
            ? { _tag: "Rename", tag, name: tag.name }
            : { _tag: "Delete", tag };
        return {
          model: { ...next, action, actionOpen: true, error: null, status: "" },
          commands,
        };
      }
      // An outside tap can blur the menu before its backdrop handles the click.
      if (
        visible &&
        message._tag === "GotMenu" &&
        message.message._tag === "Closed" &&
        message.message.focusLeft &&
        model.menu.row?.menu.isOpen &&
        !next.menu.row?.menu.isOpen
      )
        return {
          model: next,
          commands: [
            ...commands,
            FocusTagSettings({ id: rowTriggerId(tag.id), recover: true }),
          ],
        };
      return { model: next, commands };
    },
    ChangedRename: ({ name }) => ({
      model:
        model.actionOpen && !model.request && model.action?._tag === "Rename"
          ? { ...model, action: { ...model.action, name }, error: null }
          : model,
    }),
    SubmittedAction: () => {
      const { action } = model;
      if (!action || !model.actionOpen || model.request) return { model };
      return action._tag === "Rename"
        ? save(model, source, action.name, action.tag.id)
        : start(model, source.accountId, { _tag: "Delete", id: action.tag.id });
    },
    DismissedAction: () =>
      model.actionOpen && !model.request ? closeAction(model) : { model },
    ClosedAction: () => {
      if (model.actionOpen || !model.action) return { model };
      const focusId = model.deleteFocusId ?? rowTriggerId(model.action.tag.id);
      return {
        model: { ...model, action: null, deleteFocusId: null, error: null },
        ...(visible
          ? {
              commands: [FocusTagSettings({ id: focusId, recover: false })],
            }
          : {}),
      };
    },
    Loaded: ({ tags }) => ({
      model: { ...model, fallback: tags, pending: [], request: null },
    }),
    Saved: ({ tag, itemVersion }) => {
      const renamed = model.request?.operation._tag === "Rename";
      const next = {
        ...model,
        pending: confirm(model, index, { ...tag, itemVersion }),
        request: null,
        name: renamed ? model.name : "",
        status: renamed ? `Tag renamed to ${tag.name}.` : `${tag.name} added.`,
      };
      return renamed && next.actionOpen ? closeAction(next) : { model: next };
    },
    Deleted: ({ itemVersion }) => {
      const operation = model.request?.operation;
      if (operation?._tag !== "Delete") return { model };
      const tags = tagsFor(model, index) ?? [];
      const position = tags.findIndex(({ id }) => id === operation.id);
      const neighbor = tags[position + 1] ?? tags[position - 1];
      const next = {
        ...model,
        pending: confirm(model, index, {
          id: operation.id,
          name: null,
          itemVersion,
        }),
        menu: ItemActionMenu.init(menuId),
        request: null,
        status: "Tag deleted.",
      };
      return visible && next.actionOpen
        ? closeAction(next, neighbor ? rowTriggerId(neighbor.id) : createNameId)
        : {
            model: {
              ...next,
              actionOpen: false,
              deleteFocusId: null,
              action: null,
            },
          };
    },
    Failed: ({ error }) => ({
      model: { ...model, request: null, error },
    }),
    SessionExpired: () => ({ model, outMessage: OutMessage.SessionExpired() }),
    Focused: () => ({ model }),
  });
  // A write occupies the request slot, so a gap discovered while saving
  // must be handled here. Recheck unversioned writes from older workers too.
  if (
    visible &&
    (message._tag === "Saved" || message._tag === "Deleted") &&
    (message.itemVersion === null ||
      source.failed ||
      !index ||
      !itemTagCatalogComplete(index))
  ) {
    const loading = start(result.model, source.accountId, { _tag: "Load" });
    return {
      model: { ...loading.model, status: result.model.status },
      commands: [...(result.commands ?? []), ...(loading.commands ?? [])],
    };
  }
  return result;
};

const tagNameField = (
  name: string,
  readonly: boolean,
  attributes: ReadonlyArray<Attribute<Message> | ChildAttribute>,
  changed: (name: string) => Message,
  h: HtmlBuilder<Message>,
) =>
  field(
    "Tag name",
    input(
      [
        ...attributes,
        h.Value(name),
        h.Readonly(readonly),
        h.Autocomplete("off"),
        h.OnInput(changed),
      ],
      h,
    ),
    h,
  );

const deleteDialog = (model: Model, h: HtmlBuilder<Message>) => {
  const tag = model.action?._tag === "Delete" ? model.action.tag : null;
  return alertDialog(
    {
      id: "settings-tag-delete-dialog",
      ...(tag ? { triggerId: rowTriggerId(tag.id) } : {}),
      open: tag !== null && model.actionOpen,
      title: "Delete tag?",
      description: `“${tag?.name ?? ""}” will be removed from all tasks and files.`,
      confirmLabel: "Delete tag",
      pendingLabel: "Deleting…",
      pending: model.request !== null,
      disabled: false,
      error: model.error,
      onDismiss: Message.DismissedAction,
      onConfirm: Message.SubmittedAction,
      onClosed: Message.ClosedAction,
    },
    h,
  );
};

const renameDialog = (model: Model, h: HtmlBuilder<Message>) => {
  const rename = model.action?._tag === "Rename" ? model.action : null;
  const pending = model.request !== null;
  return modalDialog(
    {
      id: renameDialogId,
      ...(rename ? { triggerId: rowTriggerId(rename.tag.id) } : {}),
      open: rename !== null && model.actionOpen,
      title: "Rename tag",
      pending,
      onDismiss: Message.DismissedAction,
      onClosed: Message.ClosedAction,
      content: rename
        ? h.form(
            [
              h.Class(dialogFormClassName),
              h.OnSubmit(Message.SubmittedAction()),
            ],
            [
              tagNameField(
                rename.name,
                pending,
                [
                  h.Autofocus(true),
                  ...(model.error ? [h.AriaDescribedBy(renameErrorId)] : []),
                ],
                (name) => Message.ChangedRename({ name }),
                h,
              ),
              alert(
                {
                  message: model.error,
                  messageId: renameErrorId,
                  severity: "error",
                  announcement: "alert",
                },
                h,
              ),
              dialogFooter(
                [
                  button(
                    {
                      variant: "outline",
                      disabled: pending,
                      onClick: Message.DismissedAction(),
                      children: ["Cancel"],
                    },
                    h,
                  ),
                  button(
                    {
                      type: "submit",
                      disabled: pending,
                      focusableWhenDisabled: true,
                      attributes: [h.AriaBusy(pending)],
                      children: [pending ? "Saving…" : "Save name"],
                    },
                    h,
                  ),
                ],
                h,
              ),
            ],
          )
        : h.empty,
    },
    h,
  );
};

const tagList = (
  model: Model,
  tags: readonly Tag[] | null,
  h: HtmlBuilder<Message>,
) => {
  if (tags === null)
    return !model.error
      ? h.div([h.Class("settings-loading")], [spinner("Loading tags…", h)])
      : h.empty;
  if (!tags.length) return h.p([h.Class("account-hint")], ["No tags yet."]);
  return itemGroup(
    tags.map(({ id, name }) =>
      item(
        {
          key: id,
          title: name,
          href: tagPath(id),
          action: menu.view(
            {
              model: model.menu,
              rowKey: id,
              label: `Actions for ${name}`,
              alwaysShowTrigger: true,
              disabled: model.request !== null,
              items: [
                {
                  action: "Rename",
                  label: "Rename",
                  iconPaths: editIconPaths,
                },
                {
                  action: "Delete",
                  label: "Delete",
                  iconPaths: trashIconPaths,
                  destructive: true,
                },
              ],
              toParentMessage: toMenuMessage,
            },
            h,
          ),
        },
        h,
      ),
    ),
    h,
  );
};

export const view = Submodel.defineView<
  Model,
  Message,
  { index: ItemIndex | null }
>((model, { index }, h) => {
  const tags = tagsFor(model, index);
  const unavailable = model.request !== null || tags === null;
  const creating = model.request?.operation._tag === "Create";
  return h.section(
    [h.Class("settings-section"), h.AriaLabel("Manage tags")],
    [
      h.form(
        [h.Class("settings-tag-form"), h.OnSubmit(Message.SubmittedCreate())],
        [
          tagNameField(
            model.name,
            unavailable,
            [h.Id(createNameId)],
            (name) => Message.ChangedName({ name }),
            h,
          ),
          button(
            {
              type: "submit",
              disabled: unavailable,
              focusableWhenDisabled: creating,
              children: [creating ? "Adding…" : "Add tag"],
            },
            h,
          ),
        ],
      ),
      alert(
        {
          message: model.action ? null : model.error,
          severity: "error",
          announcement: "alert",
          action:
            tags === null && model.error
              ? button(
                  {
                    size: "sm",
                    variant: "outline",
                    onClick: Message.Requested(),
                    children: ["Retry loading tags"],
                  },
                  h,
                )
              : undefined,
        },
        h,
      ),
      visuallyHiddenStatus(model.status, h),
      tagList(model, tags, h),
      renameDialog(model, h),
      deleteDialog(model, h),
    ],
  );
});
