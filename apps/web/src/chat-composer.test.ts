import { expect, it } from "@effect/vitest";
import { vi } from "vitest";
import { Effect } from "effect";
import * as Chat from "./chat.ts";
import * as Composer from "./chat-composer.ts";
import {
  chatFirstDirectMessageApi,
  chatMessagesApi,
  newChatDirectMessage,
} from "./chat-contract.ts";
import { projectChatStageImageApi } from "./project-chat-contract.ts";

// Reducer tests use Foldkit's state without rendering StyleX components.
vi.mock("@orumai/ui", async () => {
  const Dialog = await import("../../../packages/ui/src/dialog-state.ts");
  return { Dialog };
});
vi.mock("./people.ts", () => ({ profileInitials: () => "" }));

const channel = "1".repeat(32);
const direct = "2".repeat(32);
const project = "30000000-0000-4000-8000-000000000000";
const recipient = {
  id: "peer",
  email: "peer@example.test",
  name: null,
  conversationId: null,
};

type ChatModel = typeof Chat.Model.Type;
type ComposerMessage = typeof Composer.Message.Type;
const reduce = (model: ChatModel, message: ComposerMessage) =>
  Chat.update(model, Chat.Message.GotComposerMessage({ message }));
const ready = (id: ChatModel["id"]): ChatModel => ({
  ...Chat.initial,
  id,
  ready: true,
});
const edit = (model: ChatModel, value: string) =>
  reduce(model, Composer.Message.EditedDraft({ value })).model;
const submit = (model: ChatModel) =>
  reduce(model, Composer.Message.Submitted());

it("fences completions by conversation and request and clears the current draft on success", () => {
  const oldSend = submit(edit(ready(channel), "Old conversation"));
  const opened = Chat.update(
    oldSend.model,
    Chat.Message.Opened({ id: direct }),
  );
  const loaded = Chat.update(
    opened.model,
    Chat.Message.Loaded({
      request: opened.model.request!,
      channels: [],
      directMessages: [],
      history: { messages: [], hasMore: false },
    }),
  );
  const current = submit(edit(loaded.model, "Current conversation")).model;
  const complete = (id: ChatModel["id"], request: string) =>
    reduce(current, Composer.Message.Sent({ id, request, result: "sent" }));

  expect(complete(channel, current.composer.draftId!)).toEqual({
    model: current,
    commands: [],
  });
  expect(complete(direct, oldSend.model.composer.draftId!)).toEqual({
    model: current,
    commands: [],
  });
  expect(current.composer.draft).toBe("Current conversation");

  const sent = complete(direct, current.composer.draftId!);
  expect(sent.model.composer).toEqual(Composer.initial);
  expect(sent.commands?.map(({ name }) => name)).toEqual(["LoadChat"]);
  expect(sent.commands?.[0]?.args).toMatchObject({ id: direct });
});

it("can stop an active project reply without submitting or losing the draft", () => {
  const turn = {
    sequence: 5,
    sentAt: 0,
    status: "active",
    activity: "Thinking",
    reply: "",
  } as const;
  const active = {
    ...ready(project),
    project: { revision: null, turn },
  };
  const draft = edit(active, "Next message");
  expect(submit(draft).commands).toEqual([]);

  const stop = Chat.Message.RequestedProjectAction({ action: "stop" });
  const clicked = reduce(active, Composer.Message.RequestedStop());
  const shortcut = Chat.update(draft, stop);
  for (const result of [clicked, shortcut]) {
    expect(result.commands).toHaveLength(1);
    expect(result.commands?.[0]).toMatchObject({
      name: "RunProjectChatAction",
      args: { id: project, input: { action: "stop", sequence: 5 } },
    });
    expect(Chat.update(result.model, stop).commands ?? []).toEqual([]);
  }
  expect(shortcut.model.composer.draft).toBe("Next message");
  expect(Chat.update(ready(channel), stop).commands ?? []).toEqual([]);
  expect(Chat.update(ready(project), stop).commands ?? []).toEqual([]);
  expect(
    Chat.update(
      {
        ...active,
        project: { revision: null, turn: { ...turn, status: "stopping" } },
      },
      stop,
    ).commands ?? [],
  ).toEqual([]);
});

it("replaces the first-DM route once and posts subsequent messages to its conversation", async () => {
  const fetch = vi.fn(async (url: string, _options: RequestInit) =>
    url === chatFirstDirectMessageApi
      ? Response.json({ id: direct })
      : new Response(null, { status: 204 }),
  );
  vi.stubGlobal("fetch", fetch);
  try {
    const first = submit(
      edit({ ...ready(newChatDirectMessage), recipient }, "First message"),
    );
    const completion = await Effect.runPromise(first.commands![0]!.effect);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      chatFirstDirectMessageApi,
    ]);
    expect(JSON.parse(fetch.mock.calls[0]![1].body as string)).toEqual({
      requestId: first.model.composer.draftId,
      body: "First message",
      recipientId: recipient.id,
      email: recipient.email,
    });
    const navigated = Chat.update(first.model, completion);
    expect(navigated.commands?.[0]?.name).toBe("NavigateToChatConversation");
    expect(navigated.commands?.[0]?.args).toEqual({
      id: direct,
      mode: "replace",
    });
    expect(Chat.update(navigated.model, completion).commands).toEqual([]);
    expect(submit(navigated.model).commands).toEqual([]);

    const subsequent = submit(edit(ready(direct), "Next message"));
    const nextCompletion = await Effect.runPromise(
      subsequent.commands![0]!.effect,
    );
    expect(fetch.mock.calls[1]![0]).toBe(chatMessagesApi(direct));
    expect(JSON.parse(fetch.mock.calls[1]![1].body as string)).toEqual({
      requestId: subsequent.model.composer.draftId,
      body: "Next message",
    });
    expect(
      Chat.update(subsequent.model, nextCompletion).model.composer.draft,
    ).toBe("");
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(["upload", "response"] as const)(
  "keeps the screenshot and request IDs on retry after a lost %s",
  async (lost) => {
    let fail = true;
    const fetch = vi.fn(async (_url: string, options: RequestInit) => {
      if (fail && options.method === (lost === "upload" ? "PUT" : "POST"))
        throw new Error("Connection lost");
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal("fetch", fetch);
    try {
      const file = new File(
        [Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)],
        "fixture.png",
        { type: "image/png" },
      );
      const draft = edit(ready(project), "Screenshot caption");
      const picked = reduce(
        draft,
        Composer.Message.PickedImages({ id: project, files: [file] }),
      );
      const validated = Chat.update(
        picked.model,
        await Effect.runPromise(picked.commands![0]!.effect),
      );
      const first = submit(validated.model);
      const request = first.model.composer.draftId!;
      const [image] = first.model.composer.draftImages;
      const failed = Chat.update(
        first.model,
        await Effect.runPromise(first.commands![0]!.effect),
      );
      expect(failed.model.composer).toMatchObject({
        draft: "Screenshot caption",
        draftId: request,
        draftImages: [image],
        status: "editing",
        error:
          lost === "upload"
            ? "Could not upload your screenshots. Try sending again."
            : "Could not send your message. Try again.",
      });

      const edited = submit(edit(failed.model, "Changed caption"));
      expect(edited.model.composer.draftId).not.toBe(request);
      const removed = reduce(
        failed.model,
        Composer.Message.RemovedImage({ id: image!.id }),
      );
      expect(submit(removed.model).model.composer.draftId).not.toBe(request);

      fail = false;
      const retried = submit(failed.model);
      const sent = Chat.update(
        retried.model,
        await Effect.runPromise(retried.commands![0]!.effect),
      );
      const stage = projectChatStageImageApi(project, request, image!.id);
      const post = chatMessagesApi(project);
      expect(fetch.mock.calls.map(([url]) => url)).toEqual(
        lost === "upload" ? [stage, stage, post] : [stage, post, stage, post],
      );
      for (const [, { body }] of fetch.mock.calls.filter(
        ([url]) => url === post,
      ))
        expect(JSON.parse(body as string)).toEqual({
          requestId: request,
          body: "Screenshot caption",
          imageIds: [image!.id],
        });
      expect(sent.model.composer).toEqual(Composer.initial);
      expect(sent.commands?.[0]?.args).toMatchObject({ id: project });
    } finally {
      vi.unstubAllGlobals();
    }
  },
);
