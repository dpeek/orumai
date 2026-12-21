import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { html as inertHtml } from "./route-view-test-support.ts";
import { afterEach, vi } from "vitest";
import { mailHtmlSandbox } from "./inbox-html.ts";
import {
  Message,
  open,
  pane,
  sessionExpired,
  unavailable,
  update,
} from "./search-mail-detail.ts";

vi.mock("@orumai/ui", () => ({
  button: vi.fn(),
  buttonClassName: () => "",
  ellipsisIcon: vi.fn(),
  itemDisclosure: (props: unknown, h: typeof inertHtml) =>
    h.div.children(JSON.stringify(props)),
  marker: ({ label }: { label: string }) => label,
  timestamp: (value: number) => String(value),
}));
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
  preview: "complete",
};
const received = { ...content, id, mailboxId, receivedAt: 1, unread: true };
const sent = { ...content, id: sentId, sentAt: 2, text: "Sent agenda" };
const thread = {
  messages: [
    {
      ...received,
      folder: "inbox",
      timestamp: 1,
      bodyPreview: "Received preview",
    },
    {
      ...sent,
      mailboxId,
      folder: "sent",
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

it("shows a single sent match using the Mail sandbox without message actions", async () => {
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
  expect(html).not.toMatch(
    /Delete message|Message actions|Reply|data-thread-message-id/,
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
