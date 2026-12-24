import type { EmailMessage, EmailMessageBuilder } from "@cloudflare/workers-types";
import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { Effect } from "effect";
import { vi } from "vitest";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { sendDraft } from "./mail-delivery.ts";
import { setupWorker } from "./worker-test-fixture.ts";

it("delivers mailbox addresses on each active configured domain", async () => {
  using sqlite = new Database(":memory:");
  const send = vi.fn(
    async (_message: EmailMessage | EmailMessageBuilder) => ({
      messageId: "<fixture@dpeek.com>",
    }),
  );
  const put = vi.fn(async () => ({}));
  const { db, env } = await setupWorker(sqlite, {
    INBOX_SENDING_DOMAINS: ["dpeek.com", "winterpeek.com", "orumai.app"],
    SENT_MESSAGES: { put } as unknown as WorkerEnv["SENT_MESSAGES"],
  });
  for (const [address, from] of [
    ["mail@dpeek.com", "mail@dpeek.com"],
    [" Project+Updates@WINTERPEEK.COM ", "Project+Updates@winterpeek.com"],
    ["support@orumai.app", "support@orumai.app"],
  ] as const) {
    const result = await Effect.runPromise(
      sendDraft(
        { send },
        { ...env, DB: db },
        () => {},
        {
          from: address,
          to: "recipient@example.net",
          subject: "Hello",
          text: "Hi",
        },
        undefined,
        undefined,
      ),
    );
    expect(result).toMatchObject({
      status: "sent",
      messageId: expect.any(String),
    });
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ from }));
  }
  expect(send).toHaveBeenCalledTimes(3);
  expect(put).toHaveBeenCalledTimes(3);
});

it("rejects unavailable or invalid senders before calling Cloudflare", async () => {
  using sqlite = new Database(":memory:");
  const send = vi.fn();
  const { db, env } = await setupWorker(sqlite);
  for (const [from, activeDomains] of [
    ["mail@example.net", ["example.net"]],
    ["mail@app.dpeek.com", ["dpeek.com", "app.dpeek.com"]],
    ["mail@notdpeek.com", ["dpeek.com"]],
    ["mail@winterpeek.com", ["dpeek.com", "orumai.app"]],
    ["mail@dpeek.com", undefined],
    ["invalid@@dpeek.com", ["dpeek.com"]],
  ] as const) {
    const result = await Effect.runPromise(
      sendDraft(
        { send },
        {
          ...env,
          DB: db,
          ...(activeDomains ? { INBOX_SENDING_DOMAINS: activeDomains } : {}),
        },
        () => {},
        { from, to: "recipient@example.net", subject: "Hello", text: "Hi" },
        undefined,
        undefined,
      ),
    );
    expect(result).toMatchObject({ status: "rejected", httpStatus: 503 });
  }
  expect(send).not.toHaveBeenCalled();
});
