import { expect, it } from "@effect/vitest";
import { html as h } from "./route-view-test-support.ts";
import { vi } from "vitest";
import { mailReader, messageBody, messageFromEntry } from "./inbox-reader.ts";

vi.mock("@orumai/ui", () => ({
  itemDisclosure: (
    item: { title?: string; panel?: unknown; summary?: unknown },
    builder: typeof h,
  ) => builder.div.children(JSON.stringify(item)),
  marker: (item: unknown) => item,
  timestamp: (value: number) => String(value),
}));

const entry = {
  id: "0-0000000000001-00000000-0000-4000-8000-000000000001.eml",
  subject: "Plans",
  from: "sender@example.org",
  to: "reader@example.org",
  text: "Plain body",
  html: "<p>Formatted body</p>",
  receivedAt: 1,
  preview: "complete",
} as const;

it("renders only the expanded message's actions and keeps hidden messages out of the thread", () => {
  const messages = ["first", "hidden", "last"].map((id) => ({
    ...messageFromEntry(entry),
    id,
    bodyPreview: `Preview of ${id}`,
  }));
  const onToggle = vi.fn<() => never>();
  const reveal = vi.fn<() => never>();
  const reader = mailReader(
    {
      key: "first",
      label: "Message",
      messages,
      active: {
        id: "last",
        content: messageBody(entry, h),
        actions: h.span.children("Reply"),
      },
      sender: () => ({ name: "Sender", picture: null }),
      onToggle,
      hidden: { count: 1, reveal: reveal() },
    },
    h,
  );
  expect(onToggle.mock.calls).toEqual([[messages[0]], [messages[2]]]);
  const html = JSON.stringify(reader);
  expect(html).toContain("Preview of first");
  expect(html).not.toContain("Preview of hidden");
  expect(html).not.toContain("Preview of last");
  expect(html).toContain("Show 1 hidden message");
  expect(html).toContain("Formatted body");
  expect(html.match(/Plans/g)).toHaveLength(1);
  expect(html.match(/Reply/g)).toHaveLength(1);
});

it("renders a heading before participant avatars when the conversation has no subject", () => {
  const reader = mailReader(
    {
      key: entry.id,
      label: "Message",
      messages: [messageFromEntry({ ...entry, subject: "Re: " })],
      participants: h.span.children("Participant avatars"),
      active: null,
      sender: () => ({ name: "Sender", picture: null }),
    },
    h,
  );
  const html = JSON.stringify(reader);
  expect(html).toContain('"tag":"h1"');
  expect(html).toContain("(No subject)");
  expect(html.indexOf("(No subject)")).toBeLessThan(
    html.indexOf("Participant avatars"),
  );
});

it("applies the mail reader's display state to the same message body", () => {
  const display = {
    showPlainText: false,
    imageRequest: "loading",
    imageError: false,
  };
  const formatted = JSON.stringify(messageBody(entry, h, display));
  expect(formatted).toContain("Loading images");
  expect(formatted).toContain("Formatted body");
  const plain = JSON.stringify(
    messageBody(entry, h, { ...display, showPlainText: true }),
  );
  expect(plain).toContain("Plain body");
  expect(plain).not.toContain("Loading images");
  expect(plain).not.toContain("Formatted body");
});
