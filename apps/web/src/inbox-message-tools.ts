import { DropdownMenu, Popover, trashIconPaths } from "@orumai/ui";
import { Effect, Schema } from "effect";
import { UiSchema as MessageSchema } from "effect/ui";
import type * as Compose from "./inbox-compose.ts";
import * as Attachments from "./inbox-attachments.ts";
import {
  AttachmentPart,
  type MailEntry,
  MailFolder,
  MailMessageId,
  MailRemoteImages,
  inboxAttachmentApi,
  inboxOriginalApi,
  mailMessageApi,
  trashApiPath,
} from "./inbox-contract.ts";
import { mailboxUrl } from "./mail-settings-contract.ts";
import { readSessionChange } from "./browser-session-change.ts";
import * as Command from "./route-command.ts";
import type * as Update from "./route-update.ts";

export const Target = Schema.Struct({
  id: MailMessageId,
  folder: MailFolder,
  mailboxId: Schema.NullOr(Schema.String),
  trash: Schema.Boolean,
});
export type Target = typeof Target.Type;
export const targetKey = ({ id, folder, mailboxId, trash }: Target) =>
  JSON.stringify([id, folder, mailboxId, trash]);

export const messageMenuId = (model: Model, target: Target) =>
  `${model.menu.id}-${target.mailboxId ?? ""}-${target.id}`;

export const composeTrigger = (
  model: Model,
  target: Target,
  action: Compose.Action,
) =>
  action === "reply"
    ? `${messageMenuId(model, target)}-reply`
    : DropdownMenu.buttonId(messageMenuId(model, target));

export const ViewOptions = Schema.Struct({
  target: Target,
  unread: Schema.UndefinedOr(Schema.Boolean),
  canReply: Schema.optionalKey(Schema.Boolean),
  canForward: Schema.optionalKey(Schema.Boolean),
  readPending: Schema.Boolean,
  canDelete: Schema.Boolean,
  deletePending: Schema.Boolean,
  canRestore: Schema.Boolean,
  restorePending: Schema.optionalKey(Schema.Boolean),
  restoring: Schema.optionalKey(Schema.Boolean),
});

export type Options = typeof ViewOptions.Type & {
  entry: typeof MailEntry.Type;
};

export const Model = Schema.Struct({
  menu: DropdownMenu.Model,
  popover: Popover.Model,
  attachment: Attachments.Model,
  showPlainText: Schema.Boolean,
  imageRequest: Schema.NullOr(Schema.String),
  includeBlocked: Schema.Boolean,
  imageError: Schema.Boolean,
  downloadRequest: Schema.NullOr(Schema.String),
  downloadError: Schema.NullOr(Schema.String),
});
export type Model = typeof Model.Type;

export const reset = (host: "mail" | "search-mail"): Model => ({
  menu: DropdownMenu.init({ id: `${host}-message-actions` }),
  popover: Popover.init({ id: `${host}-attachments` }),
  attachment: Attachments.initial,
  showPlainText: false,
  imageRequest: null,
  includeBlocked: false,
  imageError: false,
  downloadRequest: null,
  downloadError: null,
});

type Mutation = "toggleUnread" | "delete" | "restore";
type Action =
  | Mutation
  | Exclude<Compose.Action, "reply">
  | "download"
  | "togglePlainText"
  | "loadImages"
  | "loadBlockedImages"
  | "retryImages";

const menu = DropdownMenu.create<Action>();
export const items = (model: Model, options: Options) => {
  const { entry, target, unread } = options;
  const result: DropdownMenu.Item<Action>[] = [];
  if (options.canReply)
    result.push({
      action: "reply-all",
      label: "Reply all",
      iconPaths: ["M7 7l-5 5 5 5", "m12 7-5 5 5 5", "M7 12h9a5 5 0 0 1 5 5v2"],
    });
  if (options.canForward)
    result.push({
      action: "forward",
      label: "Forward",
      iconPaths: ["m14 7 5 5-5 5", "M19 12h-9a5 5 0 0 0-5 5v2"],
    });
  if (entry.html) {
    result.push({
      action: "togglePlainText",
      label: model.showPlainText ? "Show formatted email" : "Show plain text",
      iconPaths: ["M4 5h16M4 10h16M4 15h10M4 20h10"],
    });
    const images = entry.remoteImages;
    if (images?.blocked && !model.includeBlocked)
      result.push({
        action: "loadBlockedImages",
        label: "Load blocked images",
        iconPaths: ["M3 3h18v18H3zM3 16l5-5 4 4 4-6 5 7M7 7h.01"],
        disabled: model.imageRequest !== null,
      });
    if (model.imageError || images?.unavailable)
      result.push({
        action: "retryImages",
        label: "Retry loading images",
        iconPaths: ["M3 12a9 9 0 1 1 2.7 6.4M3 12V5m0 7h7"],
        disabled: model.imageRequest !== null,
      });
    else if (images?.available && !images.loaded && !model.includeBlocked)
      result.push({
        action: "loadImages",
        label: "Load images",
        iconPaths: ["M3 3h18v18H3zM3 16l5-5 4 4 4-6 5 7M7 7h.01"],
        disabled: model.imageRequest !== null,
      });
  }
  if (unread !== undefined)
    result.push({
      action: "toggleUnread",
      label: unread ? "Mark message read" : "Mark message unread",
      disabled: options.readPending,
      iconPaths: ["M3 5h18v14H3zM3 6l9 7 9-7"],
    });
  if (target.folder === "inbox")
    result.push({
      action: "download",
      label: "Download .eml",
      disabled: model.downloadRequest !== null,
      iconPaths: Attachments.downloadIconPaths,
    });
  if (options.canRestore)
    result.push({
      action: "restore",
      label: options.restoring ? "Restoring…" : "Restore message",
      disabled: options.restorePending,
      iconPaths: ["M9 14 4 9l5-5M4 9h10a5 5 0 0 1 0 10"],
    });
  if (options.canDelete)
    result.push({
      action: "delete",
      label: "Delete message",
      disabled: options.deletePending,
      iconPaths: trashIconPaths,
      destructive: true,
    });
  return result;
};

const requestField = { request: Schema.String };
const ImageContent = Schema.Struct({
  html: Schema.String,
  remoteImages: MailRemoteImages,
});
export const Message = MessageSchema.TaggedEnum({
  Reply: {},
  Menu: { message: DropdownMenu.Message },
  Popover: { message: Popover.Message },
  Attachment: { message: Attachments.Message },
  DownloadAttachment: { part: AttachmentPart },
  ImagesLoaded: { ...requestField, ...ImageContent.fields },
  ImagesFailed: requestField,
  DownloadReady: {
    ...requestField,
    file: Schema.instanceOf(Blob),
    name: Schema.String,
  },
  DownloadFailed: { ...requestField, name: Schema.String },
  SessionExpired: requestField,
  FocusUpdated: {},
});
export type Message = typeof Message.Type;

const responseTimeout = (signal: AbortSignal) =>
  AbortSignal.any([signal, AbortSignal.timeout(30_000)]);

const LoadImages = Command.define("LoadMailImages", {
  args: { ...Target.fields, ...requestField, includeBlocked: Schema.Boolean },
  messages: [
    Message.ImagesLoaded,
    Message.ImagesFailed,
    Message.SessionExpired,
  ],
  execute: ({ request, id, folder, mailboxId, trash, includeBlocked }) =>
    Effect.tryPromise(async (signal) => {
      const path = trash ? `${trashApiPath}/${id}` : mailMessageApi(folder, id);
      const response = await fetch(
        mailboxUrl(
          `${path}?images=${includeBlocked ? "all" : "safe"}`,
          mailboxId,
        ),
        {
          cache: "no-store",
          signal: responseTimeout(signal),
          headers: { "x-effect-auth-csrf": "1" },
        },
      );
      if (response.status === 401) return Message.SessionExpired({ request });
      if (!response.ok) return Message.ImagesFailed({ request });
      return Message.ImagesLoaded({
        request,
        ...Schema.decodeUnknownSync(ImageContent)(await response.json()),
      });
    }).pipe(Effect.orElseSucceed(() => Message.ImagesFailed({ request }))),
});

const Download = Command.define("DownloadMailFile", {
  args: { ...requestField, path: Schema.String, name: Schema.String },
  messages: [
    Message.DownloadReady,
    Message.DownloadFailed,
    Message.SessionExpired,
  ],
  execute: ({ request, path, name }) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(path, {
        cache: "no-store",
        signal: responseTimeout(signal),
      });
      if (response.status === 401) return Message.SessionExpired({ request });
      if (!response.ok) return Message.DownloadFailed({ request, name });
      return Message.DownloadReady({
        request,
        file: await response.blob(),
        name,
      });
    }).pipe(
      Effect.orElseSucceed(() => Message.DownloadFailed({ request, name })),
    ),
});

export const expiredRequest = (message: Message) =>
  message._tag === "SessionExpired"
    ? message.request
    : message._tag === "Attachment" && message.message._tag === "SessionExpired"
      ? message.message.request
      : null;

export const hasRequest = (model: Model, request: string) =>
  model.imageRequest === request ||
  model.downloadRequest === request ||
  model.attachment.preview?.request === request;

type Result = Update.Return<Model, Message> & {
  images?: typeof ImageContent.Type;
  action?: Mutation | Compose.Action;
};

const download = (
  model: Model,
  target: Target,
  path: string,
  name: string,
): Result => {
  if (model.downloadRequest) return { model };
  const request = crypto.randomUUID();
  return {
    model: { ...model, downloadRequest: request, downloadError: null },
    commands: [
      Download({ request, path: mailboxUrl(path, target.mailboxId), name }),
    ],
  };
};

export const update = (
  model: Model,
  options: Options,
  message: Message,
): Result => {
  const { target, entry } = options;
  return Message.match(message, {
    Reply: (): Result =>
      options.canReply ? { model, action: "reply" } : { model },
    Menu: ({ message }) => {
      const updated = menu.update(model.menu, message);
      const action = updated.outMessage?.value;
      const next = { ...model, menu: updated.model };
      if (
        !action ||
        !items(model, options).some(
          (item) => item.action === action && !item.disabled,
        )
      )
        return { model: next };
      switch (action) {
        case "togglePlainText":
          return { model: { ...next, showPlainText: !model.showPlainText } };
        case "loadImages":
        case "loadBlockedImages":
        case "retryImages": {
          const request = crypto.randomUUID();
          const includeBlocked =
            action === "loadBlockedImages" || model.includeBlocked;
          return {
            model: {
              ...next,
              imageRequest: request,
              includeBlocked,
              imageError: false,
            },
            commands: [LoadImages({ ...target, request, includeBlocked })],
          };
        }
        case "download":
          return download(
            next,
            target,
            target.trash
              ? `${trashApiPath}/${target.id}/original`
              : inboxOriginalApi(target.id),
            target.id,
          );
        default:
          return { model: next, action };
      }
    },
    Popover: ({ message }) => ({
      model:
        !entry.attachments?.length || model.attachment.dialog.isOpen
          ? model
          : { ...model, popover: Popover.update(model.popover, message).model },
    }),
    Attachment: ({ message }) => {
      if (message._tag === "Download")
        return update(
          model,
          options,
          Message.DownloadAttachment({ part: message.part }),
        );
      if (
        message._tag === "Opened" &&
        (message.id !== target.id ||
          !entry.attachments?.some(
            (part) => part.part === message.part && part.preview,
          ))
      )
        return { model };
      const next = Attachments.update(model.attachment, message);
      return {
        model: {
          ...model,
          attachment: next.model,
          popover:
            message._tag === "Opened"
              ? Popover.init({ id: model.popover.id })
              : model.popover,
        },
      };
    },
    DownloadAttachment: ({ part }) => {
      const attachment = entry.attachments?.find((item) => item.part === part);
      return attachment
        ? download(
            model,
            target,
            inboxAttachmentApi(target.id, part, target.trash),
            attachment.name,
          )
        : { model };
    },
    ImagesLoaded: ({ request, html, remoteImages }) =>
      model.imageRequest === request
        ? {
            model: { ...model, imageRequest: null, imageError: false },
            images: { html, remoteImages },
          }
        : { model },
    ImagesFailed: ({ request }) =>
      model.imageRequest === request
        ? { model: { ...model, imageRequest: null, imageError: true } }
        : { model },
    DownloadReady: ({ request, file, name }) => {
      if (model.downloadRequest !== request) return { model };
      const epoch = readSessionChange();
      return {
        model: { ...model, downloadRequest: null },
        commands: [
          {
            name: "SaveMailDownload",
            effect: Effect.sync(() => {
              if (readSessionChange() === epoch) {
                const url = URL.createObjectURL(file);
                const link = document.createElement("a");
                link.href = url;
                link.download = name;
                document.body.append(link);
                link.click();
                link.remove();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
              }
              return Message.FocusUpdated();
            }),
          },
        ],
      };
    },
    DownloadFailed: ({ request, name }) =>
      model.downloadRequest === request
        ? {
            model: {
              ...model,
              downloadRequest: null,
              downloadError: `Could not download ${name}. Try again.`,
            },
          }
        : { model },
    SessionExpired: () => ({ model }),
    FocusUpdated: () => ({ model }),
  });
};
