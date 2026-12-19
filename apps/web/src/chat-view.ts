import {
  chatIconPaths,
  editIconPaths,
  hashIconPaths,
  plusIconPaths,
  sidebarClassNames,
  sidebarItemClassName,
} from "@orumai/ui";
import {
  alert,
  avatar,
  button,
  empty,
  IconTooltip,
  message,
  orumaiMark,
  outlineIcon,
  PlaceLayerContent,
  toolbar,
} from "@orumai/ui/effect";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import * as ChannelEditor from "./chat-channel-editor.ts";
import * as Composer from "./chat-composer.ts";
import * as DirectMessageDialog from "./chat-direct-message-dialog.ts";
import {
  ChatMessage,
  chatAuthorPhotoApi,
  newChatDirectMessage,
} from "./chat-contract.ts";
import { chatConversationPath } from "./chat-route.ts";
import {
  canRefreshRepository,
  canStop,
  composerFor,
  draftKey,
  Message,
  projectBusy,
  type Model,
  type Props,
} from "./chat.ts";
import { markdownTemplate } from "./markdown-view.ts";
import { profileInitials } from "./people.ts";
import {
  ProjectChatAction,
  ProjectChatState,
  projectChatAssistantId,
  projectChatImageApi,
} from "./project-chat-contract.ts";
import { screenHeaderClassName } from "./workspace.ts";

type Builder = Html.H<Message>;
export const sidebarSwitcherId = "chat-sidebar-switcher";
export const compactSwitcherId = "chat-compact-switcher";
export const projectSectionId = "chat-project-section";

const toChannelEditor = (message: typeof ChannelEditor.Message.Type) =>
  Message.GotChannelEditorMessage({ message });
const toDirectMessageDialog = (
  message: typeof DirectMessageDialog.Message.Type,
) => Message.GotDirectMessageDialogMessage({ message });

const peerLabel = (peer: { name: string | null; email: string | null }) =>
  peer.name || peer.email || "Orumai account";

const loadFeedback = (error: string | null, h: Builder) =>
  error &&
  h.div.class("chat-load-feedback").children(
    alert({ message: error, severity: "error", announcement: "alert" }, h),
    button(h, {
      size: "sm",
      variant: "outline",
      onPress: Message.Changed({ id: null }),
    }).children("Retry"),
  );

const dialogTrigger = (
  h: Builder,
  {
    id,
    dialogId,
    label,
    icon,
    onPress,
  }: {
    id: string;
    dialogId: string;
    label: string;
    icon: readonly string[];
    onPress: Message;
  },
) =>
  button(h, { size: "icon-sm", variant: "ghost", onPress })
    .attrs({
      id,
      title: label,
      "aria-label": label,
      "aria-haspopup": "dialog",
      "aria-controls": dialogId,
    })
    .children(outlineIcon(h, icon));

const conversationGroup = (
  h: Builder,
  label: string,
  destinations: readonly { id: string; label: string }[],
  selected: Model["id"],
  icon: readonly string[],
  action: View.Input<Message>,
) =>
  h.section
    .class("chat-conversation-list")
    .attrs({
      "aria-label": label,
      "data-slot": "sidebar-group",
    })
    .children(
      h.div
        .class(sidebarClassNames.groupHeader)
        .attr("data-slot", "sidebar-group-header")
        .children(
          h.h2.class(sidebarClassNames.groupLabel).children(label),
          action,
        ),
      destinations.length > 0 &&
        h.nav.attr("aria-label", label).children(
          h.ul
            .class(sidebarClassNames.list)
            .attr("role", "list")
            .children(
              destinations.map(({ id, label }) =>
                h.li.key(id).children(
                  h.a
                    .class(sidebarItemClassName(id === selected))
                    .attrs({
                      href: chatConversationPath(id),
                      "data-slot": "navigation-link",
                      "aria-current": id === selected ? "true" : undefined,
                    })
                    .children(
                      h.span
                        .class(sidebarClassNames.label)
                        .children(
                          h.span
                            .class(sidebarClassNames.icon)
                            .children(outlineIcon(h, icon)),
                          h.span
                            .class(sidebarClassNames.text)
                            .attr("title", label)
                            .children(label),
                        ),
                    ),
                ),
              ),
            ),
        ),
    );

const conversationsView = (
  model: Model,
  projectsVisible: boolean,
  h: Builder,
) =>
  h.div.class("chat-conversations workspace-sidebar-groups").children(
    model.id === null && loadFeedback(model.loadError, h),
    (model.channels === null || model.directMessages === null) &&
      !model.loadError &&
      h.p
        .class("chat-placeholder")
        .attr("role", "status")
        .children("Loading conversations…"),
    conversationGroup(
      h,
      "Channels",
      model.channels
        ?.filter(({ role }) => role !== "project")
        .map(({ id, name }) => ({ id, label: name })) ?? [],
      model.id,
      hashIconPaths,
      dialogTrigger(h, {
        id: ChannelEditor.createTrigger,
        dialogId: ChannelEditor.dialogId,
        label: "Create channel",
        icon: plusIconPaths,
        onPress: toChannelEditor(ChannelEditor.Message.OpenedCreate()),
      }),
    ),
    projectsVisible &&
      h.div
        .class("chat-shell-slot")
        .onMount(PlaceLayerContent({ id: projectSectionId })),
    conversationGroup(
      h,
      "Messages",
      model.directMessages?.map(({ id, peer }) => ({
        id,
        label: peerLabel(peer),
      })) ?? [],
      model.id,
      chatIconPaths,
      dialogTrigger(h, {
        id: DirectMessageDialog.createTrigger,
        dialogId: DirectMessageDialog.dialogId,
        label: "Create direct message",
        icon: plusIconPaths,
        onPress: toDirectMessageDialog(
          DirectMessageDialog.Message.Opened({
            triggerId: DirectMessageDialog.createTrigger,
          }),
        ),
      }),
    ),
  );

const dateTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
const time = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const messageGroupWindowMs = 10 * 60 * 1000;

const plainMessage = (body: string, h: Builder) =>
  h.p.class("chat-message-text").children(body);

const normalizeWhitespace = (text: string) => text.replace(/\s+/gu, " ").trim();

const assistantReply = (body: string, h: Builder) => {
  const template = markdownTemplate(body);
  // Keep the original spacing when Markdown only produces plain paragraphs.
  if (
    !template.content.querySelector(":not(p)") &&
    normalizeWhitespace(template.content.textContent) ===
      normalizeWhitespace(body)
  )
    return plainMessage(body, h);

  for (const image of template.content.querySelectorAll("img"))
    image.replaceWith(image.alt);
  return h.div
    .class("chat-message-text chat-markdown")
    .prop("innerHTML", template.innerHTML);
};

const sentImages = (
  id: string,
  sequence: number,
  images: NonNullable<(typeof ChatMessage.Type)["images"]>,
  h: Builder,
) =>
  h.div.class("chat-sent-images").children(
    images.map((image) => {
      const url = projectChatImageApi(id, sequence, image.id);
      return h.a
        .key(image.id)
        .attrs({
          href: url,
          target: "_blank",
          rel: "noopener",
          "aria-label": `Open ${image.name}`,
        })
        .children(h.img.attrs({ src: url, alt: image.name, loading: "lazy" }));
    }),
  );

const chatMessages = (
  id: string,
  accountId: string,
  messages: Model["messages"],
  liveTurn: (typeof ProjectChatState.Type)["turn"],
  h: Builder,
) => {
  const today = new Date().toDateString();
  const liveReply = liveTurn && {
    sequence: liveTurn.sequence + 1,
    sentAt: liveTurn.sentAt,
    authorId: projectChatAssistantId,
    authorName: "Oru",
    authorEmail: null,
    body: liveTurn.reply,
    liveStatus:
      liveTurn.status === "stopping"
        ? "Stopping…"
        : (liveTurn.activity ?? "Thinking"),
  };
  const rows: readonly (typeof ChatMessage.Type & { liveStatus?: string })[] =
    liveReply ? [...messages, liveReply] : messages;
  return h.ol
    .class("chat-messages")
    .attr("role", "list")
    .children(
      rows.map((row, index) => {
        const {
          authorId,
          authorEmail,
          authorName,
          authorPhoto,
          body,
          images,
          liveStatus,
          sentAt,
          sequence,
        } = row;
        const previous = rows[index - 1];
        const continuation =
          !liveStatus &&
          previous?.authorId === authorId &&
          Math.abs(sentAt - previous.sentAt) <= messageGroupWindowMs;
        const date = new Date(sentAt);
        const timestamp = date.toDateString() === today ? time : dateTime;
        const isAssistant = authorId === projectChatAssistantId;
        const author =
          authorName ||
          (authorId === accountId ? "You" : (authorEmail ?? "Orumai account"));
        const rowId = `chat-message-${id}-${sequence}`;
        return h.li
          .key(String(sequence))
          .attrs({
            id: rowId,
            "data-continuation": continuation ? "" : undefined,
          })
          .children(
            message(
              {
                author,
                continuation,
                avatar: continuation
                  ? undefined
                  : avatar(
                      h,
                      {
                        fallback: isAssistant
                          ? orumaiMark(h, `chat-oru-${id}-${sequence}`)
                          : profileInitials(
                              authorName ?? "",
                              authorEmail ?? "",
                            ),
                        src: authorPhoto
                          ? chatAuthorPhotoApi(
                              id,
                              encodeURIComponent(authorId),
                              authorPhoto,
                            )
                          : null,
                        fit: "cover",
                      },
                      rowId,
                    ),
                timestamp: h.time
                  .attr("datetime", date.toISOString())
                  .children(timestamp.format(date)),
                status:
                  liveStatus &&
                  h.span.attr("role", "status").children(liveStatus),
                content: h.div.children(
                  body &&
                    (isAssistant
                      ? assistantReply(body, h)
                      : plainMessage(body, h)),
                  Boolean(images?.length) &&
                    images &&
                    sentImages(id, sequence, images, h),
                ),
              },
              h,
            ),
          );
      }),
    );
};

const projectTurnFeedback = (model: Model, h: Builder) => {
  const turn = model.project?.turn;
  if (
    !turn ||
    turn.status === "completed" ||
    turn.status === "active" ||
    turn.status === "stopping"
  )
    return null;
  const labels = {
    queued: "Waiting for runner",
    interrupted: "Interrupted",
    cancelled: "Cancelled",
    stopped: "Stopped",
  } as const;
  const action = (
    label: string,
    action: typeof ProjectChatAction.Type.action,
  ) =>
    button(h, {
      size: "sm",
      variant: "outline",
      props: { disabled: model.projectAction !== null },
      onPress: Message.RequestedProjectAction({ action }),
    }).children(label);
  return h.div
    .class("chat-project-status")
    .children(
      h.span.attr("role", "status").children(labels[turn.status]),
      turn.status === "queued" && action("Cancel", "cancel"),
      turn.status === "interrupted" && [
        action("Retry", "retry"),
        action("Dismiss", "cancel"),
      ],
    );
};

const chatHistory = (
  id: string,
  accountId: string,
  model: Model,
  h: Builder,
) => {
  const turn = model.project?.turn;
  const liveTurn =
    turn?.status === "active" || turn?.status === "stopping" ? turn : null;
  return h.div
    .class("chat-history")
    .attrs({
      id: `chat-history-${id}`,
      tabindex: "0",
      role: "log",
      "aria-label": "Message history",
    })
    .children(
      model.hasOlder &&
        button(h, {
          size: "sm",
          variant: "outline",
          props: { disabled: model.olderRequest !== null },
          onPress: Message.RequestedOlder(),
        }).children("Load earlier messages"),
      model.messages.length || liveTurn
        ? chatMessages(id, accountId, model.messages, liveTurn, h)
        : empty(
            { title: "No messages yet", icon: outlineIcon(h, chatIconPaths) },
            h,
          ),
      projectTurnFeedback(model, h),
    );
};

const threadContent = (model: Model, accountId: string, h: Builder) => {
  if (model.unavailable)
    return h.p
      .class("chat-placeholder")
      .attr("role", "status")
      .children("This conversation is unavailable.");
  const key = draftKey(model);
  const id = model.id;
  if (!id || !key) return null;
  if (id === newChatDirectMessage && !model.recipient)
    return h.div.class("chat-placeholder").children(
      button(h, {
        size: "sm",
        variant: "outline",
        onPress: toDirectMessageDialog(
          DirectMessageDialog.Message.Opened({
            triggerId: DirectMessageDialog.findTrigger,
          }),
        ),
      })
        .attrs({
          id: DirectMessageDialog.findTrigger,
          "aria-haspopup": "dialog",
          "aria-controls": DirectMessageDialog.dialogId,
        })
        .children("Find an account"),
    );
  if (!model.ready)
    return model.loadError
      ? null
      : h.p
          .class("chat-placeholder")
          .attr("role", "status")
          .children("Loading messages…");
  return h.div
    .class("chat-conversation")
    .key(key)
    .children(
      chatHistory(id, accountId, model, h),
      Composer.view(
        composerFor(model),
        { id, projectBusy: projectBusy(model), canStop: canStop(model) },
        h,
        (message) => Message.GotComposerMessage({ key, message }),
      ),
    );
};

export const chatView = (model: Model, props: Props, h: Builder) => {
  const channel = model.channels?.find(({ id }) => id === model.id);
  const peer =
    model.id === newChatDirectMessage
      ? model.recipient
      : model.directMessages?.find(({ id }) => id === model.id)?.peer;
  const title = channel
    ? channel.role === "project"
      ? (props.projectName ?? channel.name)
      : `#${channel.name}`
    : peer
      ? peerLabel(peer)
      : model.id === newChatDirectMessage
        ? "New direct message"
        : "Chat";
  const revision = model.project?.revision;
  return h.div
    .class("workspace chat-workspace")
    .attr("data-conversation-open", String(model.id !== null))
    .children(
      h.div
        .class("workspace-sidebar-header")
        .onMount(PlaceLayerContent({ id: sidebarSwitcherId })),
      conversationsView(model, props.projectsVisible, h),
      h.header
        .class(screenHeaderClassName("detail", "chat-channel-title"))
        .attr("tabindex", "-1")
        .children(
          toolbar(
            h,
            [
              h.div
                .class("chat-shell-slot")
                .onMount(PlaceLayerContent({ id: compactSwitcherId })),
              h.h1.attr("title", title).children(title),
              channel?.role === "owner" &&
                dialogTrigger(h, {
                  id: ChannelEditor.manageTrigger,
                  dialogId: ChannelEditor.dialogId,
                  label: "Edit channel",
                  icon: editIconPaths,
                  onPress: toChannelEditor(
                    ChannelEditor.Message.OpenedManage({ channel }),
                  ),
                }),
            ],
            channel?.role === "project" &&
              IconTooltip(h, {
                key: "refresh-repository",
                props: {
                  tooltip: {
                    label: "Refresh repository",
                    ...(revision
                      ? {
                          description: `${revision.branch} · ${revision.commit}`,
                        }
                      : {}),
                    iconPaths: ["M20 7v5h-5m5 0a8 8 0 1 0-2.3 5.7"],
                    side: "bottom",
                    align: "end",
                    trigger: {
                      _tag: "Button",
                      disabled: !canRefreshRepository(model),
                      activates: true,
                    },
                  },
                },
                onEmit: {
                  Activated: () =>
                    Message.RequestedProjectAction({ action: "refresh" }),
                },
              }),
          ),
        ),
      h.section
        .class("chat-thread")
        .attr("aria-label", title)
        .children(
          model.id !== null && loadFeedback(model.loadError, h),
          threadContent(model, props.accountId, h),
        ),
      ChannelEditor.view(model.channelEditor, h, toChannelEditor),
      DirectMessageDialog.view(
        model.directMessageDialog,
        h,
        toDirectMessageDialog,
      ),
    );
};
