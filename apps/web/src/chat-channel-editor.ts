import {
  ModalDialog,
  alert,
  button,
  dialogFooterClassName,
  field,
  inputClassName,
  item,
  itemGroup,
} from "@orumai/ui/effect";
import { Effect, Option, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { ChatStep } from "./chat.ts";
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
const Action = UiSchema.TaggedEnum({
  Create: { name: Schema.String },
  Rename: { name: Schema.String },
  Members: {},
  Search: { query: Schema.String },
  Add: { user: ChatCandidates.value },
  Remove: { id: Schema.String },
});
type Action = typeof Action.Type;

export const Model = Schema.Struct({
  open: Schema.Boolean,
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
  open: false,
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
export const dialogId = "chat-channel-editor";
export const createTrigger = "chat-create-channel";
export const manageTrigger = "chat-manage-channel";

export const Message = UiSchema.TaggedEnum({
  OpenedCreate: {},
  OpenedManage: { channel: ChatChannel },
  Dismissed: {},
  Closed: {},
  SessionExpired: {},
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

export const OutMessage = UiSchema.TaggedEnum({
  Created: { id: ChatChannelId },
  Renamed: {},
  SessionExpired: {},
});
export type OutMessage = typeof OutMessage.Type;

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

const RunAction = Command.make(
  "ManageChatChannel",
  { args: { request: Schema.String, id: ChatChannelId, action: Action } },
  ({ request, id, action }) =>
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
      if (response.status === 401) return Message.SessionExpired();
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
);

const submit = (model: Model, action: Action): ChatStep<Model, Message> => {
  if (model.channelId === null || model.pending !== null) return { model };
  const request = crypto.randomUUID();
  return {
    model: {
      ...model,
      pending: { id: request, action },
      error: null,
      status: null,
    },
    commands: [RunAction.make({ request, id: model.channelId, action })],
  };
};

const userLabel = (user: (typeof ChatCandidates.Type)[number]) =>
  user.name || user.email || "Orumai user";

const writing = (model: Model) => {
  const action = model.pending?.action._tag;
  return action !== undefined && action !== "Members" && action !== "Search";
};

export const update = (
  model: Model,
  message: Message,
): ChatStep<Model, Message, OutMessage> => {
  if ("request" in message && message.request !== model.pending?.id)
    return { model };
  return Message.match(message, {
    OpenedCreate: () =>
      model.mode === null
        ? {
            model: {
              ...model,
              open: true,
              mode: "create" as const,
              channelId: crypto.randomUUID().replaceAll("-", ""),
            },
          }
        : { model },
    OpenedManage: ({ channel }) =>
      model.mode === null && channel.role === "owner"
        ? submit(
            {
              ...model,
              open: true,
              mode: "manage",
              channelId: channel.id,
              name: channel.name,
              savedName: channel.name,
            },
            Action.Members(),
          )
        : { model },
    Dismissed: () =>
      writing(model) ? { model } : { model: { ...model, open: false } },
    Closed: () =>
      model.open
        ? { model }
        : {
            model: initial,
            ...(model.created && model.channelId
              ? { event: OutMessage.Created({ id: model.channelId }) }
              : {}),
          },
    SessionExpired: () => ({
      model: initial,
      event: OutMessage.SessionExpired(),
    }),
    EditedName: ({ value }) => ({
      model: { ...model, name: value, error: null, status: null },
    }),
    SubmittedName: () => {
      if (!model.open || model.mode === null) return { model };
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
      return Action.match(action, {
        Create: () => ({ model: { ...next, open: false, created: true } }),
        Rename: ({ name }) => ({
          model: {
            ...next,
            name,
            savedName: name,
            status: "Channel renamed.",
          },
          event: OutMessage.Renamed(),
        }),
        Members: () => ({ model: next }),
        Search: () => ({ model: next }),
        Add: ({ user }) => ({
          model: {
            ...next,
            members: next.members && [
              ...next.members.filter(({ id }) => id !== user.id),
              { ...user, role: "member" as const },
            ],
            candidates:
              next.candidates?.filter(({ id }) => id !== user.id) ?? null,
            status: `${userLabel(user)} added.`,
          },
        }),
        Remove: ({ id }) => ({
          model: {
            ...next,
            members: next.members?.filter((member) => member.id !== id) ?? null,
            candidates: null,
            removing: null,
            status: "Member removed.",
          },
        }),
      });
    },
  });
};

const submitOptions = { preventDefault: "always" } as const;

export const view = <Parent>(
  model: Model,
  h: Html.H<Parent>,
  emit: (message: Message) => Parent,
) => {
  const create = model.mode === "create";
  const pending = model.pending !== null;
  const removing = model.members?.find(({ id }) => id === model.removing);
  return ModalDialog(h, {
    key: dialogId,
    props: {
      config: {
        id: dialogId,
        open: model.open,
        title: create ? "New channel" : "Manage channel",
        triggerId: create ? createTrigger : manageTrigger,
        pending: writing(model),
        contentInSlots: true,
      },
    },
    onEmit: {
      Dismissed: () => emit(Message.Dismissed()),
      Closed: () => emit(Message.Closed()),
    },
    slots: {
      headerActions: null,
      content: h.div.class("chat-channel-editor").children(
        alert(
          { message: model.error, severity: "error", announcement: "alert" },
          h,
        ),
        !create &&
          h.section.class("chat-channel-section").children(
            h.h3.children("Add people"),
            h.p.children("New members can read the full channel history."),
            h.form
              .class("chat-channel-form")
              .on("submit", emit(Message.SubmittedQuery()), submitOptions)
              .children(
                field(
                  h,
                  "Name or email",
                  h.input
                    .class(inputClassName)
                    .attrs({
                      "data-slot": "input",
                      type: "search",
                      maxlength: String(chatPeopleSearchLimit),
                      readonly: pending ? "" : undefined,
                      autofocus: "",
                    })
                    .value(model.query)
                    .on("input", ({ value }) =>
                      emit(Message.EditedQuery({ value })),
                    ),
                ),
                button(h, {
                  size: "sm",
                  variant: "outline",
                  props: {
                    type: "submit",
                    disabled: pending || !model.query.trim(),
                    focusableWhenDisabled: true,
                  },
                }).children("Search"),
              ),
            model.candidates?.length
              ? itemGroup(
                  model.candidates.map((user) =>
                    item(
                      {
                        key: user.id,
                        title: userLabel(user),
                        description:
                          user.name && user.email
                            ? h.span.children(user.email)
                            : undefined,
                        action: button(h, {
                          size: "sm",
                          variant: "outline",
                          props: { disabled: pending },
                          onPress: emit(Message.RequestedAdd({ id: user.id })),
                        })
                          .attr("aria-label", `Add ${userLabel(user)}`)
                          .children("Add"),
                      },
                      h,
                    ),
                  ),
                  h,
                )
              : model.candidates &&
                  h.p
                    .attr("role", "status")
                    .children("No matching people to add."),
          ),
        !create &&
          h.section.class("chat-channel-section").children(
            h.h3.children("Members"),
            model.members
              ? itemGroup(
                  model.members.map((user) =>
                    item(
                      {
                        key: user.id,
                        title: userLabel(user),
                        description: h.span.children(
                          user.role === "owner"
                            ? "Owner"
                            : (user.name && user.email) || "Member",
                        ),
                        action:
                          user.role === "member"
                            ? button(h, {
                                size: "sm",
                                variant: "ghost",
                                props: { disabled: pending },
                                onPress: emit(
                                  Message.RequestedRemove({ id: user.id }),
                                ),
                              })
                                .attr("aria-label", `Remove ${userLabel(user)}`)
                                .children("Remove")
                            : undefined,
                      },
                      h,
                    ),
                  ),
                  h,
                )
              : pending
                ? h.p.attr("role", "status").children("Loading members…")
                : button(h, {
                    size: "sm",
                    variant: "outline",
                    onPress: emit(Message.RetriedMembers()),
                  }).children("Retry loading members"),
            removing &&
              h.div.class("chat-channel-section").children(
                h.p
                  .attr("role", "status")
                  .children(`Remove ${userLabel(removing)} from this channel?`),
                h.div
                  .class(dialogFooterClassName)
                  .attr("data-slot", "dialog-footer")
                  .children(
                    button(h, {
                      size: "sm",
                      variant: "outline",
                      props: { disabled: pending },
                      onPress: emit(Message.CanceledRemove()),
                    }).children("Cancel"),
                    button(h, {
                      size: "sm",
                      variant: "destructive",
                      props: { disabled: pending },
                      onPress: emit(Message.ConfirmedRemove()),
                    }).children("Confirm removal"),
                  ),
              ),
          ),
        h.form
          .class("chat-channel-form")
          .on("submit", emit(Message.SubmittedName()), submitOptions)
          .children(
            field(
              h,
              "Channel name",
              h.input
                .class(inputClassName)
                .attrs({
                  "data-slot": "input",
                  required: "",
                  maxlength: String(chatChannelNameLimit),
                  readonly: pending ? "" : undefined,
                  autofocus: create ? "" : undefined,
                })
                .value(model.name)
                .on("input", ({ value }) =>
                  emit(Message.EditedName({ value })),
                ),
            ),
            button(h, {
              size: "sm",
              props: {
                type: "submit",
                disabled:
                  pending ||
                  !model.name.trim() ||
                  model.name.trim() === model.savedName,
                focusableWhenDisabled: true,
              },
            }).children(create ? "Create channel" : "Save name"),
          ),
        model.status && h.p.attr("role", "status").children(model.status),
      ),
    },
  });
};
