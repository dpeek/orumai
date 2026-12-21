import { expect, it } from "@effect/vitest";
import { DropdownMenu } from "@orumai/ui";
import * as Compose from "./inbox-compose.ts";
import * as Inbox from "./inbox.ts";
import * as Tools from "./inbox-message-tools.ts";
import * as Attachments from "./inbox-attachments.ts";
import { Effect } from "effect";
import { html as inertHtml } from "./route-view-test-support.ts";
import { afterEach, vi } from "vitest";
import { mailHtmlSandbox } from "./inbox-html.ts";
import {
  actions,
  Message,
  setAccess,
  open,
  pane,
  refreshAfterSend,
  sessionExpired,
  unavailable,
  update,
} from "./search-mail-detail.ts";

vi.mock("@orumai/ui", async () => {
  const { noiseIconPath, trashIconPaths } =
    await import("../../../packages/ui/src/icons.ts");
  const Dialog = await import("../../../packages/ui/src/dialog-state.ts");
  const Popover = await import("../../../packages/ui/src/popover-state.ts");
  const dropdown =
    await import("../../../packages/ui/src/dropdown-menu-state.ts");
  const rowMenu =
    await import("../../../packages/ui/src/item-action-menu-state.ts");
  return {
    noiseIconPath,
    trashIconPaths,
    Dialog,
    Popover,
    DropdownMenu: {
      ...dropdown,
      create: () => ({ update: dropdown.createUpdate() }),
    },
    ItemActionMenu: {
      ...rowMenu,
      create: () => ({ update: rowMenu.createUpdate() }),
    },
    ActionMenu: (_h: unknown, { props }: { props: unknown }) =>
      JSON.stringify(props),
    PopoverPanel: (_h: unknown, { slots }: { slots: unknown }) =>
      JSON.stringify(slots),
    outlineIcon: vi.fn(),
    buttonElement: (h: typeof inertHtml, props: unknown) =>
      h.button.attr("data-props", JSON.stringify(props)),
    ellipsisIconPaths: [],
    button: vi.fn(),
    buttonClassName: () => "",
    ellipsisIcon: vi.fn(),
    itemDisclosure: (props: unknown, h: typeof inertHtml) =>
      h.div.children(JSON.stringify(props)),
    marker: ({ label }: { label: string }) => label,
    timestamp: (value: number) => String(value),
  };
});
vi.mock("./mail-avatar.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./mail-avatar.ts")>()),
  mailAvatar: vi.fn(),
}));
vi.mock("./people.ts", () => ({ profileInitials: vi.fn() }));

const sentId = "0-0000000000001-00000000-0000-4000-8000-000000000001";
const id = `${sentId}.eml`;
const mailboxId = "team";
const content = {
  subject: "Planning",
  from: "sender@example.org",
  to: "recipient@example.org",
  text: "Agenda",
  preview: "complete" as const,
};
const received = { ...content, id, mailboxId, receivedAt: 1, unread: true };
const sent = { ...content, id: sentId, sentAt: 2, text: "Sent agenda" };
const thread = {
  messages: [
    {
      ...received,
      folder: "inbox" as const,
      timestamp: 1,
      bodyPreview: "Received preview",
    },
    {
      ...sent,
      mailboxId,
      folder: "sent" as const,
      timestamp: 2,
      bodyPreview: "Sent preview",
    },
  ],
};
const send = vi.fn<(message: Message) => never>();
type Step = ReturnType<typeof open>;
const run = (step: Step, name = "LoadSearchMailDetail") =>
  Effect.runPromise(
    step.commands!.find((command) => command.name === name)!.effect,
  );
const runThread = (step: Step) => run(step, "LoadSearchMailConversation");
const render = (model: Step["model"]) =>
  JSON.stringify(pane(model, send, inertHtml).detail);
const fixture = (messages = thread.messages) =>
  vi.fn(async (url: string, _options?: RequestInit) =>
    Response.json(
      url.includes("/conversations/")
        ? { messages }
        : url.includes("/sent/")
          ? sent
          : received,
    ),
  );

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("expands the older matching message and opens another message without writing read state", async () => {
  const fetch = fixture();
  vi.stubGlobal("fetch", fetch);
  const step = open({ id, mailboxId });
  expect(render(step.model)).toContain("Opening message");

  const threadFirst = update(step.model, await runThread(step));
  const loaded = update(threadFirst.model, await run(step));
  expect(loaded.model.active?.id).toBe(id);
  expect(loaded.commands).toBeUndefined();
  const html = render(loaded.model);
  expect(html).toContain("Conversation messages");
  expect(html).toContain(content.to);
  expect(html).toContain(content.text);
  expect(html).toContain("Unread");
  expect(html).not.toContain("Received preview");
  expect(html.indexOf(id)).toBeLessThan(html.indexOf("Sent preview"));
  const handoff = `/app/mail/all/received/${sentId}?mailbox=team#message`;
  expect(pane(loaded.model, send, inertHtml).openInMail).toBe(handoff);
  expect(html).not.toContain(handoff);

  const openingSent = update(
    loaded.model,
    Message.ToggledMessage({ id: sentId }),
  );
  const showingSent = update(openingSent.model, await run(openingSent));
  expect(showingSent.model.active?.id).toBe(sentId);
  expect(render(showingSent.model)).toContain("Sent agenda");
  expect(pane(showingSent.model, send, inertHtml).openInMail).toBe(handoff);
  expect(showingSent.commands).toBeUndefined();
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    `/api/inbox/conversations/${id}?mailbox=team`,
    `/api/inbox/${id}?mailbox=team`,
    `/api/inbox/sent/${sentId}?mailbox=team`,
  ]);
  for (const call of fetch.mock.calls)
    expect(call[1]).toEqual({
      cache: "no-store",
      signal: expect.any(AbortSignal),
    });
});

it("shows a single sent match with display options and the Mail sandbox", async () => {
  const fetch = vi.fn(async (url: string) =>
    Response.json(
      url.includes("/conversations/")
        ? { messages: [thread.messages[1]] }
        : { ...sent, html: "<p>HTML agenda</p>" },
    ),
  );
  vi.stubGlobal("fetch", fetch);
  const step = open({ id: sentId, mailboxId });
  const { model } = update(
    update(step.model, await run(step)).model,
    await runThread(step),
  );
  const html = render(model);
  expect(html).toContain("HTML agenda");
  expect(html).toContain(mailHtmlSandbox);
  expect(html).toContain("no-referrer");
  expect(html).toContain("Show plain text");
  expect(html).not.toMatch(
    /Delete message|Mark message|Download \.eml|Reply|data-thread-message-id/,
  );
  expect(pane(model, send, inertHtml).openInMail).toBe(
    `/app/mail/all/${sentId}?mailbox=team#message`,
  );
});

it("keeps the match usable after a thread failure and retries only the conversation", async () => {
  const fetch = fixture();
  vi.stubGlobal("fetch", fetch);
  const step = open({ id, mailboxId });
  const entry = await run(step);
  fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
  const { model } = update(
    update(step.model, entry).model,
    await runThread(step),
  );
  expect(render(model)).toContain(content.text);
  expect(render(model)).toContain("Retry conversation");
  const retry = update(model, Message.RetryThread());
  expect(retry.commands).toHaveLength(1);
  const retried = update(retry.model, await runThread(retry));
  expect(render(retried.model)).toContain("Sent preview");
  expect(render(retried.model)).not.toContain("Retry conversation");
  expect(retried.model.entry).toEqual(received);
});

it("renders quoted text with the shared message body", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json({
      ...received,
      text: "Agenda\n\n> Previous meeting",
      preview: "truncated",
    }),
  );
  const step = open({ id, mailboxId });
  const loaded = update(step.model, await run(step));
  const html = render(loaded.model);
  expect(html).toContain("Quoted text");
  expect(html).toContain("Previous meeting");
  expect(html).toContain("This preview is shortened.");
});

it("recognizes session expiry from either current request", async () => {
  vi.stubGlobal("fetch", async () => new Response(null, { status: 401 }));
  const step = open({ id, mailboxId });
  for (const completion of [await run(step), await runThread(step)]) {
    expect(completion._tag).toBe("SessionExpired");
    if (completion._tag === "SessionExpired")
      expect(sessionExpired(step.model, completion.request)).toBe(true);
  }
});

it("rejects a mixed-mailbox conversation or an entry from a different mailbox", async () => {
  vi.stubGlobal(
    "fetch",
    fixture([
      thread.messages[0]!,
      { ...thread.messages[1]!, mailboxId: "other" },
    ]),
  );
  const step = open({ id, mailboxId });
  expect(update(step.model, await runThread(step)).model.thread).toBeNull();
  const other = open({ id, mailboxId: "other" });
  expect(update(other.model, await run(other)).model.entry).toBeNull();
});

it("ignores stale completions after a result, active message or session changes", async () => {
  vi.stubGlobal("fetch", fixture());
  const step = open({ id, mailboxId });
  const entry = await run(step);
  const conversation = await runThread(step);
  const other = open({ id, mailboxId: "other" });
  const nextMatch = open({ id: sentId, mailboxId });
  for (const next of [other, nextMatch]) {
    expect(update(next.model, conversation).model).toBe(next.model);
    expect(update(next.model, entry).model).toBe(next.model);
    expect(sessionExpired(next.model, step.model.threadRequest!)).toBe(false);
  }
  const loaded = update(step.model, conversation);
  const next = update(loaded.model, Message.ToggledMessage({ id: sentId }));
  expect(update(next.model, entry).model).toBe(next.model);
  vi.stubGlobal("localStorage", { getItem: () => "changed" });
  expect(update(step.model, conversation).model.thread).toBeNull();
  expect(update(step.model, entry).model.entry).toBeNull();
  expect(sessionExpired(step.model, step.model.threadRequest!)).toBe(false);
});

it("reveals the collapsed middle and keeps an older match visible in a long thread", async () => {
  const messages = Array.from({ length: 6 }, (_, index) => ({
    ...thread.messages[0]!,
    id: index === 0 ? id : id.replace("000001.eml", `00000${index + 1}.eml`),
    timestamp: index,
    bodyPreview: `Preview ${index}`,
    unread: false,
  }));
  vi.stubGlobal("fetch", fixture(messages));
  const step = open({ id, mailboxId });
  const { model } = update(step.model, await runThread(step));
  expect(render(model)).toContain("Show 3 hidden messages");
  expect(render(model)).not.toContain("Preview 1");
  const revealed = update(model, Message.RevealedMiddle());
  expect(render(revealed.model)).toContain("Preview 1");

  const middleId = messages[2]!.id;
  const middle = open({ id: middleId, mailboxId });
  const loaded = update(middle.model, await runThread(middle));
  expect(loaded.model.active?.id).toBe(middleId);
  expect(render(loaded.model)).toContain("Preview 1");
  expect(render(loaded.model)).not.toContain("Preview 2");
  expect(render(loaded.model)).not.toContain("hidden messages");
});

it("drops late results offline and reopens the same match on reconnect", async () => {
  vi.stubGlobal("fetch", fixture());
  const pending = open({ id, mailboxId });
  const completed = await run(pending);
  const offline = unavailable(pending.model);
  expect(update(offline, completed).model.entry).toBeNull();
  expect(pane(offline, send, inertHtml).openInMail).toBeNull();
  const reconnected = open(offline);
  expect(update(reconnected.model, completed).model.entry).toBeNull();
  expect(update(reconnected.model, await run(reconnected)).model.entry).toEqual(
    received,
  );
});

const ownerAccess = { allowed: true, manage: true, readOnly: false };
const select = (item: string) =>
  Message.Menu({
    message: DropdownMenu.Message.SelectedItem({ item }),
  });
const latest = "0-0000000000000-00000000-0000-4000-8000-000000000002.eml";
const latestMessage = { ...thread.messages[0]!, id: latest, timestamp: 3 };
const seededThread = {
  messages: [...thread.messages, latestMessage],
  archived: false,
  senderRule: { address: "latest@example.org", priority: "automatic" },
};
const withThread = (
  access = ownerAccess,
  mailbox = mailboxId,
): Step["model"] => {
  const { model } = open({ id, mailboxId: mailbox }, access);
  return {
    ...model,
    request: null,
    threadRequest: null,
    thread: {
      ...seededThread,
      senderRule: { ...seededThread.senderRule, priority: "automatic" },
      messages: seededThread.messages.map((message) => ({
        ...message,
        mailboxId: mailbox,
      })),
    },
  };
};
const complete = async (step: ReturnType<typeof update>) =>
  update(step.model, await Effect.runPromise(step.commands![0]!.effect));

it("opens the shared composer on the older expanded message and checks each action", async () => {
  const reader = {
    ...withThread(),
    id: latest,
    entry: {
      ...received,
      reply: {
        to: "sender@example.org",
        allTo: "sender@example.org",
        cc: "copy@example.org",
        threaded: true,
        deliveryAddress: "team@example.org",
      },
    },
  };
  const identities = [
    { address: "personal@example.org", mailboxId: "personal" },
    { address: "team@example.org", mailboxId },
    { address: "alias@example.org", mailboxId },
  ];
  const act = (message: Tools.Message) =>
    Message.Tools({
      key: Tools.targetKey({ id, mailboxId, folder: "inbox", trash: false }),
      message,
    });
  const pick = (item: string) =>
    act(
      Tools.Message.Menu({
        message: DropdownMenu.Message.SelectedItem({ item }),
      }),
    );
  const direct = act(Tools.Message.Reply());
  const reply = update(reader, direct, identities);
  expect(reply.compose?.reply).toMatchObject({
    originalId: id,
    searchAnchor: latest,
    mailboxId,
    mode: "reply",
    to: "sender@example.org",
  });
  expect(reply.model.active?.id).toBe(id);
  expect(reply.model.entry).toMatchObject({ unread: true });
  expect(reply.commands).toBeUndefined();

  const all = update(reader, pick("reply-all"), identities).compose!;
  expect(all.reply).toMatchObject({ originalId: id, cc: "copy@example.org" });
  expect(
    update(reader, pick("forward"), identities).compose?.reply,
  ).toMatchObject({
    mode: "forward",
    originalId: id,
    subject: "Fwd: Planning",
  });
  const sharedReader = {
    ...reader,
    access: { ...reader.access, readOnly: true },
  };
  expect(update(sharedReader, direct, identities).compose).toBeDefined();
  expect(
    update(sharedReader, pick("forward"), identities).compose,
  ).toBeUndefined();
  expect(
    update(sharedReader, direct, identities.slice(0, 1)).compose,
  ).toBeUndefined();
  expect(
    update(
      { ...reader, active: { id: latest, folder: "inbox" } },
      direct,
      identities,
    ).compose,
  ).toBeUndefined();

  const composer = Compose.update(Compose.initial, all).model;
  const loaded = Compose.update(
    composer,
    Compose.Message.LoadedSenders({
      request: composer.loadingSenders!,
      senderIdentities: identities,
      senders: identities.map(({ address }) => address),
    }),
  ).model;
  expect(loaded.senders).toEqual(["team@example.org", "alias@example.org"]);
  const sending = Compose.update(loaded, Compose.Message.Submitted());
  expect(
    Compose.update(sending.model, Compose.Message.Submitted()).commands,
  ).toBeUndefined();
  const fetch = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);
  expect((await Effect.runPromise(sending.commands![0]!.effect))._tag).toBe(
    "Sent",
  );
  expect(fetch).toHaveBeenCalledWith(
    "/api/inbox/send?mailbox=team",
    expect.objectContaining({
      method: "POST",
      body: expect.stringContaining(`"replyToId":"${id}"`),
    }),
  );
  expect(refreshAfterSend(reader).model).toMatchObject({
    id: latest,
    active: { id },
    entry: reader.entry,
  });
});

it("uses the verified mailbox and latest incoming message regardless of the expanded match", async () => {
  const fetch = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetch);
  // The same message ID may exist in two mailboxes. The current Mail URL
  // must never be used to scope a Search mutation.
  vi.stubGlobal("window", { location: { search: "?mailbox=personal" } });
  for (const mailboxId of ["team", "personal"]) {
    const reader = withThread(ownerAccess, mailboxId);
    const expanded = update(
      reader,
      Message.ToggledMessage({ id: sentId }),
    ).model;
    expect(actions(expanded).items.map(({ label }) => label)).toEqual([
      "Mark conversation read",
      "latest@example.org → Signal",
      "latest@example.org → Noise",
      "Delete conversation",
    ]);
    const writing = update(expanded, Message.Archive());
    expect(update(writing.model, Message.Archive()).commands).toBeUndefined();
    expect(update(writing.model, select("delete")).commands).toBeUndefined();
    const archived = await complete(writing);
    expect(archived.model.active?.id).toBe(sentId);
    expect(actions(archived.model).archived).toBe(true);
    const restored = await complete(
      update({ ...archived.model, threadRequest: null }, Message.Archive()),
    );
    expect(actions(restored.model).archived).toBe(false);
    expect(fetch).toHaveBeenNthCalledWith(
      mailboxId === "team" ? 1 : 3,
      `/api/inbox/conversations/${latest}/archive?mailbox=${mailboxId}`,
      expect.objectContaining({ method: "PATCH", body: '{"archived":true}' }),
    );
    expect(fetch).toHaveBeenLastCalledWith(
      `/api/inbox/conversations/${latest}/archive?mailbox=${mailboxId}`,
      expect.objectContaining({ method: "PATCH", body: '{"archived":false}' }),
    );
  }
});

it("allows a reader to change read state and a mailbox manager to archive, with no owner actions", () => {
  for (const manage of [false, true]) {
    const reader = withThread({ allowed: true, manage, readOnly: true });
    expect(actions(reader).archived).toBe(manage ? false : null);
    expect(actions(reader).items.map(({ action }) => action)).toEqual([
      "toggleUnread",
    ]);
    expect(update(reader, select("delete")).commands).toBeUndefined();
    expect(update(reader, select("noise")).commands).toBeUndefined();
  }
  const reader = withThread();
  const sent = {
    ...reader,
    id: sentId,
    thread: { messages: [thread.messages[1]!] },
  };
  expect(actions(sent)).toMatchObject({ archived: null, items: [] });
  const unverified = {
    ...reader,
    thread: {
      messages: thread.messages.map(({ mailboxId, ...message }) => message),
    },
  };
  expect(actions(unverified)).toMatchObject({ archived: null, items: [] });
});

it("uses Mail's conversation read targets, and applies the confirmed thread status", async () => {
  let readIds = [id, latest];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const target = url.includes(latest) ? latest : id;
    const { unread, conversation } = JSON.parse(String(init.body));
    readIds = unread
      ? [target]
      : conversation
        ? []
        : readIds.filter((id) => id !== target);
    return Response.json({
      latestIncomingId: latest,
      unreadIncomingIds: readIds,
      unread,
      unreadCount: readIds.length,
      version: 2,
      changed: true,
    });
  });
  vi.stubGlobal("fetch", fetch);
  const read = await complete(update(withThread(), select("toggleUnread")));
  expect(actions(read.model).items[0]?.label).toBe("Mark conversation unread");
  const unread = await complete(
    update({ ...read.model, threadRequest: null }, select("toggleUnread")),
  );
  expect(
    unread.model.thread?.messages
      .filter(({ unread }) => unread)
      .map(({ id }) => id),
  ).toEqual([latest]);
  expect(fetch.mock.calls.map(([url, init]) => [url, init.body])).toEqual([
    [
      `/api/inbox/${latest}/read?mailbox=team`,
      '{"unread":false,"conversation":true}',
    ],
    [`/api/inbox/${latest}/read?mailbox=team`, '{"unread":true}'],
  ]);
});

it("keeps the state on failure, accepts a safe retry, and ignores stale mutation completions", async () => {
  const fetch = vi.fn(async () => new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  const reader = withThread();
  const saving = update(reader, select("noise"));
  const completion = await Effect.runPromise(saving.commands![0]!.effect);
  const failure = update(saving.model, completion);
  expect(failure.model.thread).toBe(reader.thread);
  expect(failure.feedback).toMatchObject({
    _tag: "Notify",
    notification: { variant: "Error", description: "latest@example.org" },
  });
  expect(update(failure.model, completion).feedback).toBeUndefined();
  const revoked = setAccess(saving.model, {
    ...ownerAccess,
    manage: false,
  }).model;
  expect(update(revoked, completion).feedback).toBeUndefined();
  expect(
    update(withThread(ownerAccess, "personal"), completion).feedback,
  ).toBeUndefined();
  vi.stubGlobal("localStorage", { getItem: () => "new-session" });
  expect(update(saving.model, completion).feedback).toBeUndefined();
  vi.unstubAllGlobals();
  vi.stubGlobal("fetch", async () => new Response(null, { status: 204 }));
  const retry = await complete(
    update({ ...failure.model, threadRequest: null }, select("noise")),
  );
  expect(retry.model.thread?.senderRule?.priority).toBe("noise");
  expect(retry.feedback?._tag).toBe("DismissNotification");
  expect(actions(retry.model).items.map(({ action }) => action)).toContain(
    "automatic",
  );
});

it("uses Mail's batch Undo with the original mailbox after deletion in Search", async () => {
  const batchId = "00000000-0000-4000-8000-000000000004";
  const ids = [id, sentId, latest];
  const fetch = vi.fn(async () => Response.json({ batchId, ids }));
  vi.stubGlobal("fetch", fetch);
  const result = await complete(update(withThread(), select("delete")));
  expect(result.deleted?.ids).toEqual(ids);
  expect(result.feedback?._tag).toBe("Notify");
  if (
    result.feedback?._tag !== "Notify" ||
    !result.feedback.notification.action
  )
    throw new Error("Missing deletion Undo");
  const recovery = Inbox.update(
    Inbox.initial,
    Inbox.Message.ActivatedNotification({
      action: result.feedback.notification.action,
    }),
  );
  await Effect.runPromise(recovery.commands![0]!.effect);
  expect(fetch).toHaveBeenNthCalledWith(
    1,
    `/api/inbox/conversations/${id}?mailbox=team`,
    expect.objectContaining({ method: "DELETE" }),
  );
  expect(fetch).toHaveBeenNthCalledWith(
    2,
    `/api/inbox/trash/batches/${batchId}/restore?mailbox=team`,
    expect.objectContaining({ method: "POST" }),
  );
});

const tool = (model: Step["model"], message: Tools.Message) =>
  Message.Tools({
    key: Tools.targetKey({
      ...model.active!,
      mailboxId: model.mailboxId,
      trash: false,
    }),
    message,
  });
const pick = (model: Step["model"], item: string) =>
  update(
    model,
    tool(
      model,
      Tools.Message.Menu({
        message: DropdownMenu.Message.SelectedItem({ item }),
      }),
    ),
  );

it("marks the expanded older message in either mailbox without changing the other message", async () => {
  const fetch = vi.fn(async () =>
    Response.json({
      latestIncomingId: latest,
      unreadIncomingIds: [latest],
      unread: false,
      unreadCount: 1,
      version: 2,
      changed: true,
    }),
  );
  vi.stubGlobal("fetch", fetch);
  for (const mailboxId of ["team", "personal"]) {
    const model = {
      ...withThread(
        { allowed: true, manage: false, readOnly: true },
        mailboxId,
      ),
      entry: { ...received, mailboxId },
    };
    const result = await complete(pick(model, "toggleUnread"));
    expect(result.model.entry).toMatchObject({ unread: false });
    expect(result.model.thread?.messages.at(-1)?.unread).toBe(true);
    expect(fetch).toHaveBeenLastCalledWith(
      `/api/inbox/${id}/read?mailbox=${mailboxId}`,
      expect.objectContaining({ method: "PATCH", body: '{"unread":false}' }),
    );
    expect(pick(model, "delete").commands).toBeUndefined();
  }
});

it("deletes an expanded sent message by its own folder and keeps the matching result", async () => {
  const fetch = vi.fn(async () => new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  const model = {
    ...withThread(),
    active: { id: sentId, folder: "sent" as const },
    entry: sent,
  };
  expect(pick(model, "download").commands).toBeUndefined();
  expect(pick(model, "toggleUnread").commands).toBeUndefined();
  const failure = await complete(pick(model, "delete"));
  expect(failure.feedback).toMatchObject({
    notification: { variant: "Error" },
  });
  expect(failure.model.active?.id).toBe(sentId);
  expect(failure.model.thread?.messages).toHaveLength(3);
  fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
  const success = await complete(pick(failure.model, "delete"));
  expect(fetch).toHaveBeenLastCalledWith(
    `/api/inbox/sent/${sentId}?mailbox=team`,
    expect.objectContaining({ method: "DELETE" }),
  );
  expect(success.removedMessage).toBe(sentId);
  expect(success.model.active?.id).toBe(id);
  expect(success.model.thread?.messages.map(({ id }) => id)).toEqual([
    id,
    latest,
  ]);
  expect(success.feedback).toMatchObject({
    notification: { action: { id: sentId, mailboxId, _tag: "RestoreMail" } },
  });
});

it("keeps unsupported previews separate from downloadable parts and drops stale failures", async () => {
  const attachments = [
    {
      part: 0,
      name: "notes.txt",
      size: 20,
      mediaType: "text/plain",
      preview: "text" as const,
    },
    {
      part: 1,
      name: "archive.zip",
      size: 40,
      mediaType: "application/zip",
      preview: null,
    },
  ];
  const model = { ...withThread(), entry: { ...received, attachments } };
  expect(render(model)).toContain("Attachments (2)");
  expect(render(model)).toContain("Preview unavailable for archive.zip");
  expect(render(model)).toContain("Download archive.zip");
  expect(render({ ...model, entry: received })).not.toContain("Attachments (");

  const preview = (part: number) =>
    update(
      model,
      tool(
        model,
        Tools.Message.Attachment({
          message: Attachments.Message.Opened({ id, part }),
        }),
      ),
    );
  expect(preview(1).model.messageTools.attachment.dialog.isOpen).toBe(false);
  const visible = preview(0).model;
  expect(visible.messageTools.attachment.dialog.isOpen).toBe(true);
  const changed = update(visible, Message.ToggledMessage({ id: sentId })).model;
  const revoked = setAccess(visible, { ...ownerAccess, allowed: false }).model;
  expect(changed.messageTools.attachment.dialog.isOpen).toBe(false);
  expect(revoked.messageTools.attachment.dialog.isOpen).toBe(false);

  const fetch = vi.fn(async () => new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  const downloading = update(
    model,
    tool(model, Tools.Message.DownloadAttachment({ part: 1 })),
  );
  const failed = await complete(downloading);
  expect(fetch).toHaveBeenLastCalledWith(
    `/api/inbox/${id}/attachments/1?mailbox=team`,
    expect.objectContaining({ cache: "no-store" }),
  );
  expect(failed.model.messageTools.downloadError).toContain(
    "Could not download archive.zip",
  );
  expect(
    (await complete(pick(model, "download"))).model.messageTools.downloadError,
  ).toContain(".eml");
  expect(fetch).toHaveBeenLastCalledWith(
    `/api/inbox/${id}/original?mailbox=team`,
    expect.objectContaining({ cache: "no-store" }),
  );
  const pending = await Effect.runPromise(downloading.commands![0]!.effect);
  expect(update(changed, pending).model.messageTools.downloadError).toBeNull();
});

it("requests remote images only with consent, preserves it for retry and resets it on selection", async () => {
  const remoteImages = { available: 1, blocked: 1, loaded: 0, unavailable: 0 };
  const model = {
    ...withThread(),
    entry: { ...received, html: "<p>Formatted</p>", remoteImages },
  };
  const fetch = vi.fn(async () => new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", fetch);
  expect(render(model)).toContain("Load blocked images");
  expect(pick(model, "togglePlainText").model.messageTools.showPlainText).toBe(
    true,
  );
  expect(fetch).not.toHaveBeenCalled();
  const failed = await complete(pick(model, "loadBlockedImages"));
  expect(failed.model.messageTools.imageError).toBe(true);
  const retry = pick(failed.model, "retryImages");
  expect(retry.commands?.[0]?.args).toMatchObject({
    id,
    mailboxId,
    includeBlocked: true,
  });
  expect(fetch).toHaveBeenLastCalledWith(
    `/api/inbox/${id}?images=all&mailbox=team`,
    expect.objectContaining({ headers: { "x-effect-auth-csrf": "1" } }),
  );
  const shifted = update(
    retry.model,
    Message.ToggledMessage({ id: sentId }),
  ).model;
  expect(shifted.messageTools.includeBlocked).toBe(false);
  expect(
    update(shifted, await Effect.runPromise(retry.commands![0]!.effect)).model,
  ).toBe(shifted);
});
