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
import {
  ItemId,
  normalizeTagName,
  Tag,
  tagApi,
  TagName,
  tagNameKey,
  tagNameLimit,
  tagsApi,
} from "./items-contract.ts";

const Tags = Schema.Array(Tag);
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
  tags: Schema.NullOr(Tags),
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
  tags: null,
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
  ChangedName: { name: Schema.String },
  SubmittedCreate: {},
  GotMenu: { message: ItemActionMenu.Message },
  ChangedRename: { name: Schema.String },
  SubmittedAction: {},
  DismissedAction: {},
  ClosedAction: {},
  Loaded: { request: ItemId, tags: Tags },
  Saved: { request: ItemId, tag: Tag },
  Deleted: { request: ItemId },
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

const Request = Command.define("RequestTagSettings", {
  args: { request: ItemId, operation: Operation },
  messages: [
    Message.Loaded,
    Message.Saved,
    Message.Deleted,
    Message.Failed,
    Message.SessionExpired,
  ],
  execute: ({ request, operation }) => {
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
          ...(operation._tag === "Load"
            ? {}
            : {
                headers: {
                  "x-effect-auth-csrf": "1",
                  ...("name" in operation
                    ? { "content-type": "application/json" }
                    : {}),
                },
              }),
          ...("name" in operation
            ? { body: JSON.stringify({ name: operation.name }) }
            : {}),
        },
      );
      if (response.status === 401) return Message.SessionExpired({ request });
      if (
        operation._tag === "Delete" &&
        (response.ok || response.status === 404)
      )
        return Message.Deleted({ request });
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
        : Message.Saved({ request, tag: Schema.decodeUnknownSync(Tag)(body) });
    }).pipe(
      Effect.orElseSucceed(() => {
        switch (operation._tag) {
          case "Load":
            return Message.Failed({
              request,
              error: "Could not load tags. Try again.",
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

const start = (model: Model, operation: Operation): Result => {
  if (model.request) return { model };
  const id = crypto.randomUUID();
  return {
    model: { ...model, request: { id, operation }, error: null, status: "" },
    commands: [Request({ request: id, operation })],
  };
};

const save = (model: Model, inputName: string, id?: string): Result => {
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
    model.tags?.some(
      (tag) => tag.id !== id && tagNameKey(tag.name) === tagNameKey(name),
    )
  )
    return {
      model: { ...model, error: "A tag with this name already exists." },
    };
  return start(
    model,
    id ? { _tag: "Rename", id, name } : { _tag: "Create", name },
  );
};

export const update = (
  model: Model,
  message: Message,
  visible: boolean,
): Result => {
  if ("request" in message && message.request !== model.request?.id)
    return { model };
  return Message.match<Result>(message, {
    Requested: () =>
      model.request
        ? { model }
        : start(
            {
              ...model,
              tags: null,
              menu: ItemActionMenu.init(menuId),
              action: null,
              actionOpen: false,
              deleteFocusId: null,
            },
            { _tag: "Load" },
          ),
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
      model.request || model.action || !model.tags
        ? { model }
        : save(model, model.name),
    GotMenu: ({ message }) => {
      if (!("key" in message)) return { model };
      const tag = model.tags?.find(({ id }) => id === message.key);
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
        ? save(model, action.name, action.tag.id)
        : start(model, { _tag: "Delete", id: action.tag.id });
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
    Loaded: ({ tags }) => ({ model: { ...model, tags, request: null } }),
    Saved: ({ tag }) => {
      const renamed = model.request?.operation._tag === "Rename";
      const next = {
        ...model,
        tags: [
          ...(model.tags ?? []).filter(({ id }) => id !== tag.id),
          tag,
        ].sort((a, b) => tagNameKey(a.name).localeCompare(tagNameKey(b.name))),
        request: null,
        name: renamed ? model.name : "",
        status: renamed ? `Tag renamed to ${tag.name}.` : `${tag.name} added.`,
      };
      return renamed && next.actionOpen ? closeAction(next) : { model: next };
    },
    Deleted: () => {
      const operation = model.request?.operation;
      if (operation?._tag !== "Delete") return { model };
      const tags = model.tags ?? [];
      const index = tags.findIndex(({ id }) => id === operation.id);
      const neighbor = tags[index + 1] ?? tags[index - 1];
      const next = {
        ...model,
        tags: tags.filter(({ id }) => id !== operation.id),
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

const tagList = (model: Model, h: HtmlBuilder<Message>) => {
  if (model.tags === null)
    return model.request
      ? h.div([h.Class("settings-loading")], [spinner("Loading tags…", h)])
      : h.empty;
  if (!model.tags.length)
    return h.p([h.Class("account-hint")], ["No tags yet."]);
  return itemGroup(
    model.tags.map(({ id, name }) =>
      item(
        {
          key: id,
          title: name,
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

export const view = Submodel.defineView<Model, Message>((model, h) => {
  const unavailable = model.request !== null || model.tags === null;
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
            model.tags === null && model.error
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
      tagList(model, h),
      renameDialog(model, h),
      deleteDialog(model, h),
    ],
  );
});
