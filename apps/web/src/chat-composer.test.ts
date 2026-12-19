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

// Reducer tests do not render the StyleX views.
vi.mock("./chat-view.ts", () => ({ chatView: () => null }));
vi.mock("@orumai/ui/effect", () => ({}));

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
const reduce = (
  model: ChatModel,
  message: ComposerMessage,
  key = Chat.draftKey(model)!,
) => Chat.update(model, Chat.Message.GotComposerMessage({ key, message }));
const draft = Chat.composerFor;
const run = ({ commands }: ReturnType<typeof Chat.update>) => {
  const command = commands?.[0];
  if (command?._tag !== "Effect") throw new Error("Expected an Effect command");
  return Effect.runPromise(command.effect);
};
const commandArgs = ({ commands }: ReturnType<typeof Chat.update>) => {
  const command = commands?.[0];
  return command && "args" in command ? command.args : undefined;
};
const ready = (id: ChatModel["id"]): ChatModel => ({
  ...Chat.initial,
  active: true,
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
    Chat.Message.Opened({ route: { id: direct } }),
  );
  const loaded = Chat.update(
    opened.model,
    Chat.Message.Loaded({
      request: opened.model.request!,
      channels: [],
      directMessages: [],
      replaceHistory: true,
      history: { messages: [], hasMore: false },
    }),
  );
  const current = submit(edit(loaded.model, "Current conversation")).model;
  const complete = (id: ChatModel["id"], request: string) =>
    reduce(
      current,
      Composer.Message.Sent({ id, request, result: "sent" }),
      id!,
    );

  expect(complete(channel, draft(current).draftId!).model).toEqual(current);
  expect(complete(direct, draft(oldSend.model).draftId!).model).toEqual(
    current,
  );
  const backgroundSent = complete(channel, draft(oldSend.model).draftId!);
  expect(draft(backgroundSent.model).draft).toBe("Current conversation");
  expect(backgroundSent.model.drafts[channel]).toBeUndefined();
  expect(backgroundSent.commands).toEqual([]);

  const sent = complete(direct, draft(current).draftId!);
  expect(draft(sent.model)).toEqual(Composer.initial);
  expect(sent.commands?.map(({ name }) => name)).toEqual(["LoadChat"]);
  expect(commandArgs(sent)).toMatchObject({ id: direct });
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
  const drafted = edit(active, "Next message");
  expect(submit(drafted).commands).toEqual([]);

  const stop = Chat.Message.RequestedProjectAction({ action: "stop" });
  const clicked = reduce(active, Composer.Message.RequestedStop());
  const shortcut = Chat.update(drafted, stop);
  for (const result of [clicked, shortcut]) {
    expect(result.commands).toHaveLength(1);
    expect(result.commands?.[0]).toMatchObject({
      name: "RunProjectChatAction",
      args: { id: project, input: { action: "stop", sequence: 5 } },
    });
    expect(Chat.update(result.model, stop).commands ?? []).toEqual([]);
  }
  expect(draft(shortcut.model).draft).toBe("Next message");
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
    const completion = await run(first);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      chatFirstDirectMessageApi,
    ]);
    expect(JSON.parse(fetch.mock.calls[0]![1].body as string)).toEqual({
      requestId: draft(first.model).draftId,
      body: "First message",
      recipientId: recipient.id,
      email: recipient.email,
    });
    const navigated = Chat.update(first.model, completion);
    expect(navigated.event).toEqual(
      Chat.Events.Navigated({
        from: newChatDirectMessage,
        id: direct,
        mode: "replace",
      }),
    );
    expect(Chat.update(navigated.model, completion).event).toBeUndefined();
    expect(submit(navigated.model).commands).toEqual([]);

    const subsequent = submit(edit(ready(direct), "Next message"));
    const nextCompletion = await run(subsequent);
    expect(fetch.mock.calls[1]![0]).toBe(chatMessagesApi(direct));
    expect(JSON.parse(fetch.mock.calls[1]![1].body as string)).toEqual({
      requestId: draft(subsequent.model).draftId,
      body: "Next message",
    });
    expect(
      draft(Chat.update(subsequent.model, nextCompletion).model).draft,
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
      const drafted = edit(ready(project), "Screenshot caption");
      const picked = reduce(
        drafted,
        Composer.Message.PickedImages({ id: project, files: [file] }),
      );
      const validated = Chat.update(picked.model, await run(picked));
      const first = submit(validated.model);
      const request = draft(first.model).draftId!;
      const [image] = draft(first.model).draftImages;
      const failed = Chat.update(first.model, await run(first));
      expect(draft(failed.model)).toMatchObject({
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
      expect(draft(edited.model).draftId).not.toBe(request);
      const removed = reduce(
        failed.model,
        Composer.Message.RemovedImage({ id: image!.id }),
      );
      expect(draft(submit(removed.model).model).draftId).not.toBe(request);

      fail = false;
      const retried = submit(failed.model);
      const sent = Chat.update(retried.model, await run(retried));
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
      expect(draft(sent.model)).toEqual(Composer.initial);
      expect(commandArgs(sent)).toMatchObject({ id: project });
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it("restores the channel draft and ignores an old history response after switching", () => {
  const drafted = edit(ready(channel), "Saved channel draft");
  const refreshing = Chat.update(
    drafted,
    Chat.Message.Changed({ id: channel }),
  );
  const switched = Chat.update(
    refreshing.model,
    Chat.Message.Opened({ route: { id: direct } }),
  );
  const old = Chat.update(
    switched.model,
    Chat.Message.Loaded({
      request: refreshing.model.request!,
      channels: [],
      directMessages: [],
      history: { messages: [], hasMore: false },
      replaceHistory: false,
    }),
  );
  expect(old.model).toBe(switched.model);
  expect(draft(old.model)).toBe(Composer.initial);
  const returned = Chat.update(
    old.model,
    Chat.Message.Opened({ route: { id: channel } }),
  );
  expect(draft(returned.model).draft).toBe("Saved channel draft");
});

it.each([401, 404])(
  "distinguishes session expiry from conversation access loss (%i)",
  async (status) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status })),
    );
    try {
      const submitted = submit(edit(ready(channel), "Private draft"));
      const result = Chat.update(submitted.model, await run(submitted));
      expect(draft(result.model)).toBe(Composer.initial);
      if (status === 401) {
        expect(result.event).toEqual(Chat.Events.SessionExpired());
        expect(result.model).toBe(Chat.initial);
      } else {
        expect(result.event).toBeUndefined();
        expect(result.model.unavailable).toBe(true);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  },
);
