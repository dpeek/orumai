import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { html as inertHtml } from "./route-view-test-support.ts";
import { afterEach, vi } from "vitest";
import { mailHtmlSandbox } from "./inbox-html.ts";
import {
  Message,
  open,
  pane,
  unavailable,
  update,
} from "./search-mail-detail.ts";

vi.mock("@orumai/ui", () => ({
  button: vi.fn(),
  buttonClassName: () => "",
  ellipsisIcon: vi.fn(),
  itemDisclosure: (props: unknown, h: typeof inertHtml) =>
    h.div.children(JSON.stringify(props)),
  timestamp: (value: number) => String(value),
}));
vi.mock("./mail-avatar.ts", () => ({ mailAvatar: vi.fn() }));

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
const received = { ...content, id, mailboxId, receivedAt: 1 };
const send = vi.fn<(message: Message) => never>();
const run = (step: ReturnType<typeof open>) =>
  Effect.runPromise(step.commands![0]!.effect);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("previews the selected mailbox without marking the message as read", async () => {
  const fetch = vi.fn(async () => Response.json(received));
  vi.stubGlobal("fetch", fetch);
  const step = open({ id, mailboxId });
  expect(JSON.stringify(pane(step.model, send, inertHtml))).toContain(
    "Opening message",
  );
  const loaded = update(step.model, await run(step));
  expect(loaded.commands).toBeUndefined();
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    `/api/inbox/${id}?mailbox=team`,
    { cache: "no-store", signal: expect.any(AbortSignal) },
  );
  const { title, detail } = pane(loaded.model, send, inertHtml);
  expect(title).toBe(content.subject);
  const html = JSON.stringify(detail);
  expect(html).toContain("inbox-reader");
  expect(html).toContain("Conversation messages");
  expect(html).toContain(content.from);
  expect(html).toContain(content.to);
  expect(html).toContain(content.text);
  expect(html).toContain(
    `/app/mail/all/received/${sentId}?mailbox=team#message`,
  );
});

it("uses the conversation reader for quoted text without offering inbox actions", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json({
      ...received,
      unread: true,
      text: "Agenda\n\n> Previous meeting",
      preview: "truncated",
    }),
  );
  const step = open({ id, mailboxId });
  const { model, commands } = update(step.model, await run(step));
  expect(commands).toBeUndefined();
  const html = JSON.stringify(pane(model, send, inertHtml).detail);
  expect(html).toContain("Unread");
  expect(html).toContain("Quoted text");
  expect(html).toContain("Previous meeting");
  expect(html).toContain("This preview is shortened.");
  expect(html).not.toMatch(/Delete message|Message actions|Reply/);
});

it("uses the sent endpoint and the Mail sandbox for HTML", async () => {
  const fetch = vi.fn(async () =>
    Response.json({
      ...content,
      id: sentId,
      sentAt: 1,
      html: "<p>HTML agenda</p>",
    }),
  );
  vi.stubGlobal("fetch", fetch);
  const step = open({ id: sentId, mailboxId });
  const { model } = update(step.model, await run(step));
  expect(fetch).toHaveBeenCalledWith(
    `/api/inbox/sent/${sentId}?mailbox=team`,
    expect.anything(),
  );
  const html = JSON.stringify(pane(model, send, inertHtml).detail);
  expect(html).toContain("HTML agenda");
  expect(html).toContain(mailHtmlSandbox);
  expect(html).toContain("no-referrer");
});

it("rejects responses for another mailbox and ignores stale completions after retry", async () => {
  vi.stubGlobal("fetch", async () => Response.json(received));
  const step = open({ id, mailboxId: "other" });
  const stale = await run(step);
  const { model } = update(step.model, stale);
  expect(model.entry).toBeNull();
  expect(JSON.stringify(pane(model, send, inertHtml))).toContain("unavailable");
  const retry = update(model, Message.Retry());
  expect(update(retry.model, stale).model).toBe(retry.model);
  vi.stubGlobal("fetch", async () => new Response(null, { status: 401 }));
  expect(await run(retry)).toEqual(
    Message.SessionExpired({ request: retry.model.request! }),
  );
});

it("drops a loaded message when the browser session changes", async () => {
  vi.stubGlobal("fetch", async () => Response.json(received));
  const step = open({ id, mailboxId });
  const response = await run(step);
  const other = open({ id, mailboxId: "other" });
  expect(update(other.model, response).model).toBe(other.model);
  vi.stubGlobal("localStorage", { getItem: () => "changed" });
  expect(update(step.model, response).model.entry).toBeNull();
});

it("drops late Mail detail after going offline and reopens the same match on reconnect", async () => {
  vi.stubGlobal("fetch", async () => Response.json(received));
  const pending = open({ id, mailboxId });
  const completed = await run(pending);
  const offline = unavailable(pending.model);
  expect(update(offline, completed).model.entry).toBeNull();
  expect(JSON.stringify(pane(offline, send, inertHtml))).not.toContain(
    "Open in Mail",
  );
  const reconnected = open(offline);
  expect(update(reconnected.model, completed).model.entry).toBeNull();
  expect(update(reconnected.model, await run(reconnected)).model.entry).toEqual(
    received,
  );
});
