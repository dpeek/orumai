import {
  CreationBinding,
  checkUploadDestination,
  creationHeaders,
} from "./creation-destination.ts";
import { checkReplicaAccess } from "./browser-replica-caches.ts";
import { readSessionChange } from "./browser-session-change.ts";
import {
  ItemSource,
  itemCursor,
  itemsAccessHeader,
} from "./item-sync-contract.ts";
import { replicaScope, scopeRevoked } from "./replica-scope.ts";
import { tasksAccountHeader } from "./tasks-contract.ts";
import { Effect, Schema } from "effect";
import { Command, Update } from "foldkit";
import { defineMessageUnion } from "foldkit/message";
import { FileName, fileNameHeader } from "./files-contract.ts";
import {
  imageUploadError,
  imageUploadName,
  validateImageUpload,
} from "./image-upload.ts";
import { ItemId } from "./items-contract.ts";
import {
  InlineImagePaste,
  InlineImageUploads,
} from "./markdown-editor-contract.ts";
import {
  TaskAttachment,
  taskAttachmentIdHeader,
  taskAttachmentsApi,
  taskInlineImageHeader,
} from "./task-attachment-contract.ts";

export const StagedScreenshot = Schema.Struct({
  ...InlineImagePaste.fields,
  name: FileName,
  error: Schema.NullOr(Schema.String),
});

export const Model = Schema.Struct({
  taskId: Schema.NullOr(ItemId),
  pending: Schema.Array(ItemId),
  inlineImageUploads: InlineImageUploads,
});
type Model = typeof Model.Type;

export const initial: Model = {
  taskId: null,
  pending: [],
  inlineImageUploads: {},
};

export const Message = defineMessageUnion({
  Picked: { taskId: ItemId, ...InlineImagePaste.fields },
  Uploaded: { request: ItemId },
  Failed: { request: ItemId, error: Schema.String },
  SessionExpired: { request: ItemId },
  Validated: {
    draftId: ItemId,
    id: ItemId,
    screenshot: Schema.NullOr(StagedScreenshot),
    error: Schema.NullOr(Schema.String),
  },
});
type Message = typeof Message.Type;
const OutMessage = defineMessageUnion({ SessionExpired: {} });
type OutMessage = typeof OutMessage.Type;

const uploadFailed = "Could not upload the image. Try inserting it again.";

export const ValidateDraftScreenshot = Command.define(
  "ValidateDraftTaskImage",
  {
    args: { draftId: ItemId, ...InlineImagePaste.fields },
    messages: [Message.Validated],
    execute: ({ draftId, id, file }) =>
      Effect.promise(async () => {
        const result = await validateImageUpload(file);
        return Message.Validated({
          draftId,
          id,
          screenshot:
            typeof result === "string"
              ? null
              : { id, name: result.name, file, error: null },
          error: typeof result === "string" ? result : null,
        });
      }),
  },
);

const readFailure = Schema.decodeUnknownOption(
  Schema.Struct({ error: Schema.String }),
);

export const Run = Command.define("UploadTaskImage", {
  args: {
    taskId: ItemId,
    ...InlineImagePaste.fields,
    name: FileName,
    accountId: Schema.optionalKey(Schema.String),
    source: Schema.optionalKey(ItemSource),
    destination: Schema.optionalKey(CreationBinding),
    epoch: Schema.NullOr(Schema.String),
  },
  messages: [Message.Uploaded, Message.Failed, Message.SessionExpired],
  execute: ({
    taskId,
    id,
    file,
    name,
    accountId,
    source,
    destination,
    epoch,
  }) => {
    const fail = (error: string) => Message.Failed({ request: id, error });
    return Effect.tryPromise(async (signal) => {
      const current = () =>
        epoch === readSessionChange() &&
        !(accountId && source && scopeRevoked(replicaScope(accountId, source)));
      if (accountId && destination) {
        const problem = await checkUploadDestination(
          accountId,
          destination,
          signal,
        );
        if (problem) return fail(problem);
      }
      if (!current()) return fail(uploadFailed);
      const response = await fetch(taskAttachmentsApi(taskId), {
        method: "POST",
        cache: "no-store",
        signal,
        headers: {
          ...(accountId ? { [tasksAccountHeader]: accountId } : {}),
          ...(source ? { [itemsAccessHeader]: itemCursor(source, 0) } : {}),
          [fileNameHeader]: encodeURIComponent(name),
          [taskAttachmentIdHeader]: id,
          [taskInlineImageHeader]: "1",
          ...creationHeaders(destination),
          "x-effect-auth-csrf": "1",
        },
        body: file,
      });
      if (!current()) return fail(uploadFailed);
      if (accountId) checkReplicaAccess(response, accountId, source);
      if (response.status === 401 || response.status === 403)
        return Message.SessionExpired({ request: id });
      if (!response.ok) {
        const problem = readFailure(await response.json());
        return fail(
          problem._tag === "Some" ? problem.value.error : uploadFailed,
        );
      }
      const attachment = Schema.decodeUnknownSync(TaskAttachment)(
        await response.json(),
      );
      return attachment.id === id
        ? Message.Uploaded({ request: id })
        : fail(uploadFailed);
    }).pipe(Effect.catch(() => Effect.succeed(fail(uploadFailed))));
  },
});

const settle = (model: Model, id: string, outcome: true | string): Model => ({
  ...model,
  pending: model.pending.filter((pending) => pending !== id),
  inlineImageUploads: { ...model.inlineImageUploads, [id]: outcome },
});

export const update = (
  model: Model,
  message: Message,
  accountId?: string,
  source?: ItemSource,
): Update.ReturnWithOutMessage<Model, Message, OutMessage> => {
  if ("request" in message && !model.pending.includes(message.request))
    return { model };
  return Message.match(message, {
    Picked: ({ taskId, id, file }) => {
      const current = model.taskId === taskId ? model : { ...initial, taskId };
      const name = imageUploadName(file);
      const error = imageUploadError(file, name);
      return error
        ? { model: settle(current, id, error) }
        : {
            model: { ...current, pending: [...current.pending, id] },
            commands: [
              Run({
                taskId,
                id,
                file,
                name,
                epoch: readSessionChange(),
                ...(accountId ? { accountId } : {}),
                ...(source ? { source } : {}),
              }),
            ],
          };
    },
    Uploaded: ({ request }) => ({ model: settle(model, request, true) }),
    Failed: ({ request, error }) => ({ model: settle(model, request, error) }),
    SessionExpired: ({ request }) => ({
      model: settle(model, request, uploadFailed),
      outMessage: OutMessage.SessionExpired(),
    }),
    Validated: () => ({ model }),
  });
};
