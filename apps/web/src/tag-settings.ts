import { editIconPaths, ellipsisIconPaths, trashIconPaths } from "@orumai/ui";
import {
  alert,
  AlertDialog,
  button,
  dialogFooterClassName,
  dialogFormClassName,
  DropdownMenu,
  field,
  inputClassName,
  item,
  itemGroup,
  ModalDialog,
  spinner,
  visuallyHiddenStatus,
} from "@orumai/ui/effect";
import { Effect, Schema, Stream } from "effect";
import {
  Command,
  type Component,
  Subscription,
  UiSchema,
  View,
} from "effect/ui";
import { Html } from "effect/ui/html";
import { itemChecks, refreshItems } from "./item-replica.ts";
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
const Catalog = Schema.Struct({
  version: Schema.Natural,
  tags: Schema.NullOr(Tags),
});
export const catalogFrom = (index: ItemIndex | null) =>
  index && {
    version: index.version,
    tags: itemTagCatalogComplete(index) ? itemTagCatalog(index) : null,
  };

export const Props = Schema.Struct({
  accountId: Schema.String,
  visible: Schema.Boolean,
  readable: Schema.Boolean,
  catalog: Schema.NullOr(Catalog),
  needsFallback: Schema.Boolean,
});
export type Props = typeof Props.Type;

const ConfirmedEdit = Schema.Struct({
  id: ItemId,
  name: Schema.NullOr(TagName),
  itemVersion: Schema.NullOr(Schema.Natural),
});
type ConfirmedEdit = typeof ConfirmedEdit.Type;
const Operation = UiSchema.TaggedEnum({
  Load: {},
  Create: { name: TagName },
  Rename: { id: ItemId, name: TagName },
  Delete: { id: ItemId },
});
type Operation = typeof Operation.Type;
const DialogAction = UiSchema.TaggedEnum({
  Rename: { tag: Tag, name: Schema.String },
  Delete: { tag: Tag },
});
const ActionName = Schema.Literals(["Rename", "Delete"]);
const createNameId = "settings-tag-name";
const renameDialogId = "settings-tag-dialog";
const renameErrorId = "settings-tag-name-error";
const menuId = (id: string) => `settings-tag-actions-${id}`;
const rowTriggerId = (id: string) => `${menuId(id)}-trigger`;

const Model = Schema.Struct({
  fallback: Schema.NullOr(Tags),
  pending: Schema.Array(ConfirmedEdit),
  name: Schema.String,
  openMenu: Schema.NullOr(ItemId),
  action: Schema.NullOr(DialogAction),
  actionOpen: Schema.Boolean,
  deleteFocusId: Schema.NullOr(Schema.String),
  request: Schema.NullOr(Schema.Struct({ id: ItemId, operation: Operation })),
  error: Schema.NullOr(Schema.String),
  status: Schema.String,
});
type Model = typeof Model.Type;
const initial: Model = {
  fallback: null,
  pending: [],
  name: "",
  openMenu: null,
  action: null,
  actionOpen: false,
  deleteFocusId: null,
  request: null,
  error: null,
  status: "",
};

export const hasDraft = (model: Model | undefined) =>
  Boolean(
    model?.name ||
    (model?.action?._tag === "Rename" &&
      model.action.name !== model.action.tag.name),
  );

export const Message = UiSchema.TaggedEnum({
  SourceChanged: { entering: Schema.Boolean, catalogChanged: Schema.Boolean },
  RefreshFallback: {},
  ChangedName: { name: Schema.String },
  SubmittedCreate: {},
  OpenedMenu: { id: ItemId },
  ClosedMenu: { id: ItemId, focusLeft: Schema.Boolean },
  PickedAction: { id: ItemId, action: ActionName },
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
});
type Message = typeof Message.Type;
export const Events = UiSchema.TaggedEnum({ SessionExpired: {} });
type Events = typeof Events.Type;
type Update = Component.Update<Model, Message, Events, Props>;

const Focus = Command.make(
  "FocusTagSettings",
  { args: { id: Schema.String, recover: Schema.Boolean } },
  ({ id, recover }) =>
    Effect.callback<void>((resume) => {
      const frame = requestAnimationFrame(() => {
        if (!recover || document.activeElement === document.body) {
          const target = document.getElementById(id);
          if (target && !target.matches(":disabled")) target.focus();
          else document.getElementById(createNameId)?.focus();
        }
        resume(Effect.void);
      });
      return Effect.sync(() => cancelAnimationFrame(frame));
    }),
);

const loadError = "Could not load tags. Try again.";
type RequestArgs = {
  accountId: string;
  request: string;
  operation: Operation;
};
export const requestTags = ({ accountId, request, operation }: RequestArgs) =>
  Effect.tryPromise(async (signal) => {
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
    const itemVersion = itemVersionOf(response);
    if (operation._tag === "Delete" && (response.ok || response.status === 404))
      return Message.Deleted({ request, itemVersion });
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
      ? Message.Loaded({ request, tags: Schema.decodeUnknownSync(Tags)(body) })
      : Message.Saved({
          request,
          itemVersion,
          tag: Schema.decodeUnknownSync(Tag)(body),
        });
  }).pipe(
    Effect.orElseSucceed(() =>
      Message.Failed({
        request,
        error: {
          Load: loadError,
          Create: "Could not save the tag. Try again.",
          Rename: "Could not save the tag. Try again.",
          Delete: "Could not delete the tag. Try again.",
        }[operation._tag],
      }),
    ),
  );

export const Request = Command.make(
  "RequestTagSettings",
  { args: { accountId: Schema.String, request: ItemId, operation: Operation } },
  requestTags,
);

const isPending = (
  edit: ConfirmedEdit,
  version: number,
  tags: readonly Tag[],
) => {
  if (edit.itemVersion !== null) return edit.itemVersion > version;
  // A legacy worker provides no cursor. Wait for the item to agree.
  return (tags.find(({ id }) => id === edit.id)?.name ?? null) !== edit.name;
};

const applyEdits = (tags: readonly Tag[], edits: readonly ConfirmedEdit[]) => {
  if (!edits.length) return tags;
  const byId = new Map(tags.map((tag) => [tag.id, tag]));
  for (const { id, name } of edits) {
    if (name === null) byId.delete(id);
    else byId.set(id, { id, name });
  }
  return [...byId.values()].sort(compareTags);
};

export const tagsFor = (model: Model, { readable, catalog }: Props) => {
  if (!readable) return null;
  if (model.fallback) return model.fallback;
  const tags = catalog?.tags;
  return tags
    ? applyEdits(
        tags,
        model.pending.filter((edit) => isPending(edit, catalog.version, tags)),
      )
    : null;
};

const prepare = (model: Model, accountId: string, operation: Operation) => {
  const id = crypto.randomUUID();
  return {
    model: { ...model, request: { id, operation }, error: null, status: "" },
    command: Request.make({ accountId, request: id, operation }),
  };
};

const start = ($: Update, operation: Operation, model = $.model) => {
  const request = prepare(model, $.props.accountId, operation);
  return $.set(request.model).run(request.command);
};

const receive = ($: Update, model: Model) => {
  const { props } = $;
  const loading = model.request?.operation._tag === "Load";
  if (!props.readable)
    return {
      ...model,
      fallback: null,
      request: loading ? null : model.request,
      action: null,
      actionOpen: false,
      openMenu: null,
    };
  if (props.needsFallback)
    return props.visible && !model.request
      ? start($, Operation.Load(), model)
      : model;
  const { catalog } = props;
  const tags = catalog?.tags;
  if (!tags) return model;
  return {
    ...model,
    fallback: null,
    request: loading ? null : model.request,
    error: loading || model.error === loadError ? null : model.error,
    pending: model.pending.filter((edit) =>
      isPending(edit, catalog.version, tags),
    ),
  };
};

const confirm = (model: Model, { catalog }: Props, edit: ConfirmedEdit) => ({
  fallback: model.fallback && applyEdits(model.fallback, [edit]),
  pending: [
    ...model.pending.filter(({ id }) => id !== edit.id),
    ...(!catalog?.tags || isPending(edit, catalog.version, catalog.tags)
      ? [edit]
      : []),
  ],
});

const finishWrite = ($: Update, model: Model, itemVersion: number | null) => {
  if (
    $.props.readable &&
    (itemVersion === null ||
      ($.props.visible && ($.props.needsFallback || !$.props.catalog)))
  ) {
    const load = prepare(model, $.props.accountId, Operation.Load());
    return $.set({ ...load.model, status: model.status }).run(load.command);
  }
  return model;
};

const save = ($: Update, inputName: string, id?: string) => {
  const name = normalizeTagName(inputName);
  if (!Schema.is(TagName)(name))
    return $.evolve({
      error: name
        ? `Use ${tagNameLimit} characters or fewer.`
        : "Enter a tag name.",
    });
  if (
    tagsFor($.model, $.props)?.some(
      (tag) => tag.id !== id && tagNameKey(tag.name) === tagNameKey(name),
    )
  )
    return $.evolve({ error: "A tag with this name already exists." });
  return start(
    $,
    id ? Operation.Rename({ id, name }) : Operation.Create({ name }),
  );
};

const tagNameField = (
  h: Html.H<Message>,
  name: string,
  readonly: boolean,
  changed: (name: string) => Message,
  attrs: Record<string, string | undefined>,
) =>
  field(
    h,
    "Tag name",
    h.input
      .class(inputClassName)
      .attrs({
        ...attrs,
        "data-slot": "input",
        autocomplete: "off",
        readonly: readonly ? "" : undefined,
      })
      .value(name)
      .on("input", ({ value }) => changed(value)),
  );

const dialogs = (h: Html.H<Message>, model: Model) => {
  const { action, actionOpen, request, error } = model;
  if (!action) return undefined;
  const pending = request !== null;
  const triggerId = rowTriggerId(action.tag.id);
  if (action._tag === "Delete")
    return AlertDialog(h, {
      key: "delete",
      props: {
        config: {
          id: "settings-tag-delete-dialog",
          triggerId,
          open: actionOpen,
          title: "Delete tag?",
          description: `“${action.tag.name}” will be removed from all tasks and files.`,
          confirmLabel: "Delete tag",
          pendingLabel: "Deleting…",
          pending,
          disabled: false,
          error,
        },
      },
      onEmit: {
        Dismissed: () => Message.DismissedAction(),
        Confirmed: () => Message.SubmittedAction(),
        Closed: () => Message.ClosedAction(),
      },
    });

  return ModalDialog(h, {
    key: "rename",
    props: {
      config: {
        id: renameDialogId,
        open: actionOpen,
        title: "Rename tag",
        triggerId,
        pending,
        contentInSlots: true,
      },
    },
    onEmit: {
      Dismissed: () => Message.DismissedAction(),
      Closed: () => Message.ClosedAction(),
    },
    slots: {
      content: h.form
        .class(dialogFormClassName)
        .on("submit", Message.SubmittedAction(), { preventDefault: "always" })
        .children(
          tagNameField(
            h,
            action.name,
            pending,
            (name) => Message.ChangedRename({ name }),
            {
              autofocus: "",
              "aria-describedby": error ? renameErrorId : undefined,
            },
          ),
          alert(
            {
              message: error,
              messageId: renameErrorId,
              severity: "error",
              announcement: "alert",
            },
            h,
          ),
          h.div
            .class(dialogFooterClassName)
            .attr("data-slot", "dialog-footer")
            .children(
              button(h, {
                variant: "outline",
                props: { disabled: pending },
                onPress: Message.DismissedAction(),
              }).children("Cancel"),
              button(h, {
                props: {
                  type: "submit",
                  disabled: pending,
                  focusableWhenDisabled: true,
                },
              })
                .attr("aria-busy", pending ? "true" : "false")
                .children(pending ? "Saving…" : "Save name"),
            ),
        ),
    },
  });
};

const tagList = (
  h: Html.H<Message>,
  model: Model,
  tags: readonly Tag[] | null,
) => {
  if (tags === null)
    return model.error
      ? undefined
      : h.div.class("settings-loading").children(spinner("Loading tags…", h));
  if (!tags.length) return h.p.class("account-hint").children("No tags yet.");
  return itemGroup(
    tags.map(({ id, name }) => {
      const label = `Actions for ${name}`;
      return item(
        {
          key: id,
          title: name,
          href: tagPath(id),
          action: DropdownMenu(h, {
            key: id,
            props: {
              menuId: menuId(id),
              label,
              content: {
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
                options: { align: "end", disabled: model.request !== null },
              },
              triggers: [
                { id: rowTriggerId(id), label, iconPaths: ellipsisIconPaths },
              ],
              contextLabel: null,
              rowLinkId: null,
              hideRowTrigger: false,
              open: model.openMenu === id,
              triggerSize: "icon",
            },
            onEmit: {
              Opened: () => Message.OpenedMenu({ id }),
              Submenu: () => undefined,
              Closed: ({ focusLeft }) => Message.ClosedMenu({ id, focusLeft }),
              Picked: ({ action }) =>
                Schema.is(ActionName)(action)
                  ? Message.PickedAction({ id, action })
                  : undefined,
            },
          }),
        },
        h,
      );
    }),
    h,
  );
};

const refreshFallback = (accountId: string) =>
  Subscription.make("RefreshFallbackTagCatalog", accountId, (id) =>
    itemChecks(id).pipe(
      Stream.drop(1),
      Stream.filter((scopes) => scopes === undefined),
      Stream.map(() => Message.RefreshFallback()),
    ),
  );

export const TagSettings = Html.component({
  name: "TagSettings",
  props: Props,
  model: Model,
  message: Message,
  events: Events,
}).make({
  init: ($) => {
    const { visible, readable, needsFallback, accountId } = $.props;
    if (!visible || !readable || !needsFallback) return initial;
    const load = prepare(initial, accountId, Operation.Load());
    return $.set(load.model).run(load.command);
  },
  onPropsChange: (props, previous) => {
    const catalogChanged =
      props.readable !== previous.readable ||
      props.needsFallback !== previous.needsFallback ||
      props.catalog?.version !== previous.catalog?.version ||
      props.catalog?.tags !== previous.catalog?.tags;
    return catalogChanged || props.visible !== previous.visible
      ? Message.SourceChanged({
          entering: props.visible && !previous.visible,
          catalogChanged,
        })
      : undefined;
  },
  subscriptions: ({ model, props }) =>
    props.visible && props.readable && (props.needsFallback || model.fallback)
      ? [refreshFallback(props.accountId)]
      : [],
  update: {
    SourceChanged: ($, { entering, catalogChanged }) => {
      const model = $.props.visible
        ? entering && !$.model.request
          ? { ...$.model, error: null, status: "" }
          : $.model
        : {
            ...$.model,
            action: null,
            actionOpen: false,
            deleteFocusId: null,
            openMenu: null,
          };
      return catalogChanged || (entering && $.props.needsFallback)
        ? receive($, model)
        : model;
    },
    RefreshFallback: ($) =>
      $.props.visible && $.props.readable && !$.model.request
        ? start($, Operation.Load())
        : $.model,
    ChangedName: ($, { name }) => $.evolve({ name, error: null, status: "" }),
    SubmittedCreate: ($) =>
      $.model.request || $.model.action || !tagsFor($.model, $.props)
        ? $.model
        : save($, $.model.name),
    OpenedMenu: ($, { id }) => $.evolve({ openMenu: id }),
    ClosedMenu: ($, { id, focusLeft }) => {
      if ($.model.openMenu !== id) return $.model;
      const next = $.evolve({ openMenu: null });
      return focusLeft && $.props.visible
        ? next.run(
            Command.asNoop(Focus.make({ id: rowTriggerId(id), recover: true })),
          )
        : next;
    },
    PickedAction: ($, { id, action }) => {
      if ($.model.request || $.model.action) return $.model;
      const tag = tagsFor($.model, $.props)?.find((tag) => tag.id === id);
      return tag
        ? $.evolve({
            action:
              action === "Rename"
                ? DialogAction.Rename({ tag, name: tag.name })
                : DialogAction.Delete({ tag }),
            actionOpen: true,
            error: null,
            status: "",
          })
        : $.model;
    },
    ChangedRename: ($, { name }) => {
      const { action, actionOpen, request } = $.model;
      return actionOpen && !request && action?._tag === "Rename"
        ? $.evolve({ action: { ...action, name }, error: null })
        : $.model;
    },
    SubmittedAction: ($) => {
      const { action, actionOpen, request } = $.model;
      if (!actionOpen || !action || request || !$.props.readable)
        return $.model;
      return action._tag === "Rename"
        ? save($, action.name, action.tag.id)
        : start($, Operation.Delete({ id: action.tag.id }));
    },
    DismissedAction: ($) =>
      $.model.actionOpen && !$.model.request
        ? $.evolve({ actionOpen: false })
        : $.model,
    ClosedAction: ($) => {
      const { action, actionOpen, deleteFocusId } = $.model;
      if (!action || actionOpen) return $.model;
      const next = $.evolve({ action: null, deleteFocusId: null, error: null });
      return $.props.visible
        ? next.run(
            Command.asNoop(
              Focus.make({
                id: deleteFocusId ?? rowTriggerId(action.tag.id),
                recover: false,
              }),
            ),
          )
        : next;
    },
    Loaded: ($, { request, tags }) =>
      $.model.request?.id === request
        ? $.evolve({
            fallback: tags,
            pending: $.model.pending.filter(
              (edit) => edit.itemVersion !== null,
            ),
            request: null,
          })
        : $.model,
    Saved: ($, { request, tag, itemVersion }) => {
      const { model, props } = $;
      if (model.request?.id !== request) return model;
      const renamed = model.request.operation._tag === "Rename";
      return finishWrite(
        $,
        {
          ...model,
          ...confirm(model, props, { ...tag, itemVersion }),
          request: null,
          actionOpen: false,
          name: renamed ? model.name : "",
          status: renamed
            ? `Tag renamed to ${tag.name}.`
            : `${tag.name} added.`,
        },
        itemVersion,
      );
    },
    Deleted: ($, { request, itemVersion }) => {
      const { model, props } = $;
      const operation = model.request?.operation;
      if (model.request?.id !== request || operation?._tag !== "Delete")
        return model;
      const tags = tagsFor(model, props) ?? [];
      const position = tags.findIndex(({ id }) => id === operation.id);
      const deleted = model.action?.tag;
      const neighbor =
        position >= 0
          ? (tags[position + 1] ?? tags[position - 1])
          : deleted &&
            (tags.find((tag) => compareTags(tag, deleted) > 0) ?? tags.at(-1));
      return finishWrite(
        $,
        {
          ...model,
          ...confirm(model, props, {
            id: operation.id,
            name: null,
            itemVersion,
          }),
          request: null,
          openMenu: null,
          actionOpen: false,
          deleteFocusId: neighbor ? rowTriggerId(neighbor.id) : createNameId,
          status: "Tag deleted.",
        },
        itemVersion,
      );
    },
    Failed: ($, { request, error }) =>
      $.model.request?.id === request
        ? $.evolve({ request: null, error })
        : $.model,
    SessionExpired: ($, { request }) =>
      $.model.request?.id === request
        ? $.emit(Events.SessionExpired())
        : $.model,
  },
  view: (h, model) => {
    if (!h.props.visible) return View.text("");
    const tags = tagsFor(model, h.props);
    const unavailable = model.request !== null || tags === null;
    const creating = model.request?.operation._tag === "Create";
    return h.section
      .class("settings-section")
      .attr("aria-label", "Manage tags")
      .children(
        h.form
          .class("settings-tag-form")
          .on("submit", Message.SubmittedCreate(), { preventDefault: "always" })
          .children(
            tagNameField(
              h,
              model.name,
              unavailable,
              (name) => Message.ChangedName({ name }),
              { id: createNameId },
            ),
            button(h, {
              props: {
                type: "submit",
                disabled: unavailable,
                focusableWhenDisabled: creating,
              },
            }).children(creating ? "Adding…" : "Add tag"),
          ),
        alert(
          {
            message: model.action ? null : model.error,
            severity: "error",
            announcement: "alert",
            action:
              tags === null && model.error && h.props.readable
                ? button(h, {
                    size: "sm",
                    variant: "outline",
                    onPress: Message.RefreshFallback(),
                  }).children("Retry loading tags")
                : undefined,
          },
          h,
        ),
        visuallyHiddenStatus(model.status, h),
        tagList(h, model, tags),
        dialogs(h, model),
      );
  },
});
