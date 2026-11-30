import {
  Dialog,
  alert,
  button,
  field,
  input,
  item,
  itemGroup,
} from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, Submodel, Update } from "foldkit";
import type { ChildAttribute, HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import {
  ChatCandidates,
  ChatChannel,
  ChatChannelId,
  ChatChannelName,
  ChatMembers,
  chatCandidatesApi,
  chatChannelApi,
  chatChannelNameLimit,
  chatChannelsApi,
  chatMemberApi,
  chatMembersApi,
  chatPeopleSearchLimit,
} from "./chat-contract.ts";

const Mode = Schema.Literals(["create", "manage"]);
const Action = defineMessageUnion({
  Create: { name: Schema.String },
  Rename: { name: Schema.String },
  Members: {},
  Search: { query: Schema.String },
  Add: { user: ChatCandidates.value },
  Remove: { id: Schema.String },
});
type Action = typeof Action.Type;

export const Model = Schema.Struct({
  dialog: Dialog.Model,
  mode: Schema.NullOr(Mode),
  channelId: Schema.NullOr(ChatChannelId),
  created: Schema.Boolean,
  name: Schema.String,
  savedName: Schema.String,
  members: Schema.NullOr(ChatMembers),
  query: Schema.String,
  candidates: Schema.NullOr(ChatCandidates),
  removing: Schema.NullOr(Schema.String),
  pending: Schema.NullOr(Schema.Struct({ id: Schema.String, action: Action })),
  error: Schema.NullOr(Schema.String),
  status: Schema.NullOr(Schema.String),
});
type Model = typeof Model.Type;

export const initial: Model = {
  dialog: Dialog.init({ id: "chat-channel-editor" }),
  mode: null,
  channelId: null,
  created: false,
  name: "",
  savedName: "",
  members: null,
  query: "",
  candidates: null,
  removing: null,
  pending: null,
  error: null,
  status: null,
};
export const dialogId = initial.dialog.id;

export const Message = defineMessageUnion({
  OpenedCreate: {},
  OpenedManage: { channel: ChatChannel },
  GotDialogMessage: { message: Dialog.Message },
  EditedName: { value: Schema.String },
  SubmittedName: {},
  EditedQuery: { value: Schema.String },
  SubmittedQuery: {},
  RetriedMembers: {},
  RequestedAdd: { id: Schema.String },
  RequestedRemove: { id: Schema.String },
  CanceledRemove: {},
  ConfirmedRemove: {},
  LoadedMembers: { request: Schema.String, members: ChatMembers },
  FoundCandidates: { request: Schema.String, candidates: ChatCandidates },
  Saved: { request: Schema.String, action: Action },
  Failed: { request: Schema.String, error: Schema.String },
});
type Message = typeof Message.Type;

export const OutMessage = defineMessageUnion({
  Created: { id: ChatChannelId },
  Renamed: {},
});
type OutMessage = typeof OutMessage.Type;

const toDialogMessage = (message: typeof Dialog.Message.Type) =>
  Message.GotDialogMessage({ message });
const foldDialog = Update.foldChild({
  update: Dialog.update,
  read: (model: Model) => Option.some(model.dialog),
  write: (model, dialog) => ({ ...model, dialog }),
  toParentMessage: toDialogMessage,
  foldOutMessage: () => (model) => ({ model }),
});

const apiError = Schema.Struct({ error: Schema.String });
const failed = "Could not update the channel. Try again.";
const requestFor = (id: string, action: Action) =>
  Action.match(action, {
    Create: ({ name }) => [chatChannelsApi, "POST", { id, name }] as const,
    Rename: ({ name }) => [chatChannelApi(id), "PATCH", { name }] as const,
    Members: () => [chatMembersApi(id), "GET", null] as const,
    Search: ({ query }) =>
      [
        `${chatCandidatesApi(id)}?${new URLSearchParams({ q: query })}`,
        "GET",
        null,
      ] as const,
    Add: ({ user }) =>
      [chatMemberApi(id, encodeURIComponent(user.id)), "PUT", null] as const,
    Remove: ({ id: memberId }) =>
      [
        chatMemberApi(id, encodeURIComponent(memberId)),
        "DELETE",
        null,
      ] as const,
  });

const runAction = Command.define("ManageChatChannel", {
  args: { request: Schema.String, id: ChatChannelId, action: Action },
  messages: [
    Message.LoadedMembers,
    Message.FoundCandidates,
    Message.Saved,
    Message.Failed,
  ],
  execute: ({ request, id, action }) =>
    Effect.tryPromise(async (signal) => {
      const [path, method, body] = requestFor(id, action);
      const response = await fetch(path, {
        method,
        signal,
        ...(method === "GET"
          ? {}
          : {
              headers: {
                "x-effect-auth-csrf": "1",
                ...(body ? { "content-type": "application/json" } : {}),
              },
              ...(body ? { body: JSON.stringify(body) } : {}),
            }),
      });
      if (!response.ok) {
        const error = Schema.decodeUnknownOption(apiError)(
          await response.json(),
        );
        return Message.Failed({
          request,
          error: Option.isSome(error) ? error.value.error : failed,
        });
      }
      if (action._tag === "Members")
        return Message.LoadedMembers({
          request,
          members: Schema.decodeUnknownSync(ChatMembers)(await response.json()),
        });
      if (action._tag === "Search")
        return Message.FoundCandidates({
          request,
          candidates: Schema.decodeUnknownSync(ChatCandidates)(
            await response.json(),
          ),
        });
      return Message.Saved({ request, action });
    }).pipe(
      Effect.orElseSucceed(() => Message.Failed({ request, error: failed })),
    ),
});

const submit = (
  model: Model,
  action: Action,
): Update.Return<Model, Message> => {
  if (model.channelId === null || model.pending !== null) return { model };
  const request = crypto.randomUUID();
  return {
    model: {
      ...model,
      pending: { id: request, action },
      error: null,
      status: null,
    },
    commands: [runAction({ request, id: model.channelId, action })],
  };
};

const userLabel = (user: (typeof ChatCandidates.Type)[number]) =>
  user.name || user.email || "Orumai user";

export const update = (
  model: Model,
  message: Message,
): Update.ReturnWithOutMessage<Model, Message, OutMessage> => {
  if ("request" in message && message.request !== model.pending?.id)
    return { model };
  return Message.match<Update.ReturnWithOutMessage<Model, Message, OutMessage>>(
    message,
    {
      OpenedCreate: () =>
        model.mode === null
          ? foldDialog(
              {
                ...model,
                mode: "create",
                channelId: crypto.randomUUID().replaceAll("-", ""),
              },
              Dialog.Message.RequestedOpen(),
            )
          : { model },
      OpenedManage: ({ channel }) => {
        if (model.mode !== null || channel.role !== "owner") return { model };
        const opened: Model = {
          ...model,
          mode: "manage",
          channelId: channel.id,
          name: channel.name,
          savedName: channel.name,
        };
        return Update.combine(opened, [
          (next) => foldDialog(next, Dialog.Message.RequestedOpen()),
          (next) => submit(next, Action.Members()),
        ]);
      },
      GotDialogMessage: ({ message }) => {
        const action = model.pending?.action._tag;
        if (
          message._tag === "RequestedClose" &&
          action &&
          action !== "Members" &&
          action !== "Search"
        )
          return { model };
        if (
          message._tag === "CompletedCloseDialog" ||
          message._tag === "FailedShowDialog" ||
          message._tag === "FailedAcquireResources" ||
          message._tag === "Unmounted"
        ) {
          const closed = foldDialog(model, message);
          return {
            ...closed,
            model: { ...initial, dialog: closed.model.dialog },
            ...(model.created &&
            model.channelId &&
            message._tag === "CompletedCloseDialog"
              ? { outMessage: OutMessage.Created({ id: model.channelId }) }
              : {}),
          };
        }
        return foldDialog(model, message);
      },
      EditedName: ({ value }) => ({
        model: { ...model, name: value, error: null, status: null },
      }),
      SubmittedName: () => {
        if (!model.dialog.isOpen || model.mode === null) return { model };
        const name = Schema.decodeUnknownOption(ChatChannelName)(model.name);
        if (Option.isNone(name))
          return { model: { ...model, error: "Enter a channel name." } };
        return submit(
          model,
          model.mode === "create"
            ? Action.Create({ name: name.value })
            : Action.Rename({ name: name.value }),
        );
      },
      EditedQuery: ({ value }) => ({
        model: {
          ...model,
          query: value,
          candidates: null,
          error: null,
          status: null,
        },
      }),
      SubmittedQuery: () => {
        const query = model.query.trim();
        return model.mode === "manage" && query
          ? submit(model, Action.Search({ query }))
          : { model };
      },
      RetriedMembers: () =>
        model.mode === "manage" ? submit(model, Action.Members()) : { model },
      RequestedAdd: ({ id }) => {
        const user = model.candidates?.find((candidate) => candidate.id === id);
        return model.mode === "manage" && user
          ? submit(model, Action.Add({ user }))
          : { model };
      },
      RequestedRemove: ({ id }) => ({
        model: { ...model, removing: id, error: null, status: null },
      }),
      CanceledRemove: () => ({ model: { ...model, removing: null } }),
      ConfirmedRemove: () =>
        model.mode === "manage" && model.removing
          ? submit(model, Action.Remove({ id: model.removing }))
          : { model },
      LoadedMembers: ({ members }) => ({
        model: { ...model, pending: null, members },
      }),
      FoundCandidates: ({ candidates }) => ({
        model: { ...model, pending: null, candidates },
      }),
      Failed: ({ error }) => ({ model: { ...model, pending: null, error } }),
      Saved: ({ action }) => {
        const next: Model = { ...model, pending: null };
        return Action.match<
          Update.ReturnWithOutMessage<Model, Message, OutMessage>
        >(action, {
          Create: () =>
            foldDialog(
              { ...next, created: true },
              Dialog.Message.RequestedClose(),
            ),
          Rename: ({ name }) => ({
            model: {
              ...next,
              name,
              savedName: name,
              status: "Channel renamed.",
            },
            outMessage: OutMessage.Renamed(),
          }),
          Members: () => ({ model: next }),
          Search: () => ({ model: next }),
          Add: ({ user }) => ({
            model: {
              ...next,
              members: next.members && [
                ...next.members.filter(({ id }) => id !== user.id),
                { ...user, role: "member" },
              ],
              candidates:
                next.candidates?.filter(({ id }) => id !== user.id) ?? null,
              status: `${userLabel(user)} added.`,
            },
          }),
          Remove: ({ id }) => ({
            model: {
              ...next,
              members:
                next.members?.filter((member) => member.id !== id) ?? null,
              candidates: null,
              removing: null,
              status: "Member removed.",
            },
          }),
        });
      },
    },
  );
};

const nameForm = (
  model: Model,
  initialFocus: ReadonlyArray<ChildAttribute>,
  h: HtmlBuilder<Message>,
) =>
  h.form(
    [h.Class("chat-channel-form"), h.OnSubmit(Message.SubmittedName())],
    [
      field(
        "Channel name",
        input(
          [
            ...initialFocus,
            h.Required(true),
            h.Maxlength(chatChannelNameLimit),
            h.Value(model.name),
            h.Readonly(model.pending !== null),
            h.OnInput((value) => Message.EditedName({ value })),
          ],
          h,
        ),
        h,
      ),
      button(
        {
          size: "sm",
          type: "submit",
          disabled:
            model.pending !== null ||
            !model.name.trim() ||
            model.name.trim() === model.savedName,
          focusableWhenDisabled: true,
          children: [model.mode === "create" ? "Create channel" : "Save name"],
        },
        h,
      ),
    ],
  );

const peopleEditor = (
  model: Model,
  initialFocus: ReadonlyArray<ChildAttribute>,
  h: HtmlBuilder<Message>,
) => {
  const pending = model.pending !== null;
  const removing = model.members?.find(({ id }) => id === model.removing);
  return [
    h.section(
      [h.Class("chat-channel-section")],
      [
        h.h3([], ["Add people"]),
        h.p([], ["New members can read the full channel history."]),
        h.form(
          [h.Class("chat-channel-form"), h.OnSubmit(Message.SubmittedQuery())],
          [
            field(
              "Name or email",
              input(
                [
                  ...initialFocus,
                  h.Type("search"),
                  h.Maxlength(chatPeopleSearchLimit),
                  h.Value(model.query),
                  h.Readonly(pending),
                  h.OnInput((value) => Message.EditedQuery({ value })),
                ],
                h,
              ),
              h,
            ),
            button(
              {
                size: "sm",
                type: "submit",
                variant: "outline",
                disabled: pending || !model.query.trim(),
                focusableWhenDisabled: true,
                children: ["Search"],
              },
              h,
            ),
          ],
        ),
        model.candidates?.length
          ? itemGroup(
              model.candidates.map((user) =>
                item(
                  {
                    key: user.id,
                    title: userLabel(user),
                    ...(user.name && user.email
                      ? { description: h.span([], [user.email]) }
                      : {}),
                    action: button(
                      {
                        size: "sm",
                        variant: "outline",
                        ariaLabel: `Add ${userLabel(user)}`,
                        disabled: pending,
                        onClick: Message.RequestedAdd({ id: user.id }),
                        children: ["Add"],
                      },
                      h,
                    ),
                  },
                  h,
                ),
              ),
              h,
            )
          : model.candidates
            ? h.p([h.Role("status")], ["No matching people to add."])
            : h.empty,
      ],
    ),
    h.section(
      [h.Class("chat-channel-section")],
      [
        h.h3([], ["Members"]),
        model.members
          ? itemGroup(
              model.members.map((user) =>
                item(
                  {
                    key: user.id,
                    title: userLabel(user),
                    description: h.span(
                      [],
                      [
                        user.role === "owner"
                          ? "Owner"
                          : (user.name && user.email) || "Member",
                      ],
                    ),
                    ...(user.role === "member"
                      ? {
                          action: button(
                            {
                              size: "sm",
                              variant: "ghost",
                              ariaLabel: `Remove ${userLabel(user)}`,
                              disabled: pending,
                              onClick: Message.RequestedRemove({ id: user.id }),
                              children: ["Remove"],
                            },
                            h,
                          ),
                        }
                      : {}),
                  },
                  h,
                ),
              ),
              h,
            )
          : pending
            ? h.p([h.Role("status")], ["Loading members…"])
            : button(
                {
                  size: "sm",
                  variant: "outline",
                  onClick: Message.RetriedMembers(),
                  children: ["Retry loading members"],
                },
                h,
              ),
        removing
          ? h.div(
              [h.Class("chat-channel-section")],
              [
                h.p(
                  [h.Role("status")],
                  [`Remove ${userLabel(removing)} from this channel?`],
                ),
                Dialog.footer(
                  [
                    button(
                      {
                        size: "sm",
                        variant: "outline",
                        disabled: pending,
                        onClick: Message.CanceledRemove(),
                        children: ["Cancel"],
                      },
                      h,
                    ),
                    button(
                      {
                        size: "sm",
                        variant: "destructive",
                        disabled: pending,
                        onClick: Message.ConfirmedRemove(),
                        children: ["Confirm removal"],
                      },
                      h,
                    ),
                  ],
                  h,
                ),
              ],
            )
          : h.empty,
      ],
    ),
  ];
};

export const view = Submodel.defineView<Model, Message, object>(
  (model, _inputs, h) =>
    Dialog.view(
      {
        model: model.dialog,
        title: model.mode === "create" ? "New channel" : "Manage channel",
        toParentMessage: toDialogMessage,
        content: (initialFocus) =>
          h.div(
            [h.Class("chat-channel-editor")],
            [
              alert(
                {
                  message: model.error,
                  severity: "error",
                  announcement: "alert",
                },
                h,
              ),
              model.mode === "manage"
                ? h.div(
                    [h.Class("chat-channel-editor")],
                    peopleEditor(model, initialFocus, h),
                  )
                : h.empty,
              nameForm(model, model.mode === "create" ? initialFocus : [], h),
              model.status ? h.p([h.Role("status")], [model.status]) : h.empty,
            ],
          ),
      },
      h,
    ),
);
