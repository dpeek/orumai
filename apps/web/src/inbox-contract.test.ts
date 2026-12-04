import { expect, it } from "@effect/vitest";
import { Schema } from "effect";
import {
  InboxDraft,
  InboxSend,
  OutgoingAttachments,
  folderPath,
  mailMessageLink,
  mailMessagePage,
  mailRouteFor,
  outgoingAttachmentLimit,
} from "./inbox-contract.ts";

const key = "0-8199999999990-00000000-0000-4000-8000-000000000000";
const inboxId = `${key}.eml`;
const draft = {
  to: "a@example.net, b@example.net",
  cc: "c@example.net",
  subject: "Files",
  text: "Attached",
};
const file = {
  filename: "test.bin",
  type: "application/octet-stream",
  content: "AAECA/8=",
};
const isOutgoingAttachments = Schema.is(OutgoingAttachments);

it("uses /app/mail for the inbox and its folders", () => {
  expect(folderPath("inbox")).toBe("/app/mail");
  expect(folderPath("trash")).toBe("/app/mail/trash");
  expect(mailRouteFor("/app/mail/trash")).toEqual({
    folder: "trash",
    id: null,
  });
  expect(mailRouteFor("/app/mail")).toEqual({ folder: "inbox", id: null });
  expect(mailRouteFor("/app/mail/noise")).toEqual({
    folder: "noise",
    id: null,
  });
  expect(mailRouteFor("/inbox")).toBeNull();
  expect(mailRouteFor(`/inbox/${key}`)).toBeNull();
  expect(mailRouteFor("/mail")).toBeNull();
  expect(mailRouteFor(`/mail/all/received/${key}`)).toBeNull();
});

it("routes received mail without exposing the stored .eml suffix", () => {
  for (const folder of ["inbox", "noise", "archive"] as const) {
    const path = mailMessagePage(folder, inboxId);
    expect(path).toBe(`${folderPath(folder)}/${key}`);
    expect(mailRouteFor(path)).toEqual({ folder, id: inboxId });
    expect(mailRouteFor(`${path}.eml`)).toBeNull();
  }

  const isoId =
    "2026-11-20T00:00:00.000Z-00000000-0000-4000-8000-000000000000.eml";
  expect(mailRouteFor(mailMessagePage("inbox", isoId))).toEqual({
    folder: "inbox",
    id: isoId,
  });
});

it("distinguishes received and sent mail with matching key stems", () => {
  for (const folder of ["all", "trash"] as const) {
    const received = mailMessagePage(folder, inboxId);
    const sent = mailMessagePage(folder, key);
    expect(received).toBe(`/app/mail/${folder}/received/${key}`);
    expect(sent).toBe(`/app/mail/${folder}/${key}`);
    expect(mailRouteFor(received)).toEqual({ folder, id: inboxId });
    expect(mailRouteFor(`${sent}.eml`)).toBeNull();
    expect(mailRouteFor(`${received}.eml`)).toBeNull();
    expect(mailRouteFor(sent)).toEqual({ folder, id: key });
  }
  expect(mailRouteFor(mailMessagePage("sent", key))).toEqual({
    folder: "sent",
    id: key,
  });
  expect(mailRouteFor(`/app/mail/sent/${inboxId}`)).toBeNull();
});

it("keeps message citations focused on the linked message in All Mail", () => {
  for (const id of [inboxId, key]) {
    const url = new URL(mailMessageLink(id), "https://example.net");
    expect(url.pathname).toBe(mailMessagePage("all", id));
    expect(mailRouteFor(url.pathname, url.hash.slice(1))).toEqual({
      folder: "all",
      id,
      focusMessage: true,
    });
  }
});

it("validates recipient lists before sending", () => {
  expect(Schema.is(InboxDraft)(draft)).toBe(true);
  for (const to of [
    "a@example.net,",
    "invalid",
    "a@example.net\r\nBcc: evil@example.net",
    Array(21).fill("a@example.net").join(","),
  ])
    expect(Schema.is(InboxDraft)({ ...draft, to })).toBe(false);
});

it("accepts 20 attachments with valid filenames", () => {
  expect(isOutgoingAttachments(Array(20).fill(file))).toBe(true);
  expect(isOutgoingAttachments(Array(21).fill(file))).toBe(false);
  expect(isOutgoingAttachments([{ ...file, filename: "../test" }])).toBe(false);
});

it("accepts a 7.2 MB attachment", () => {
  const content = new Uint8Array(7_200_000).toBase64();
  expect(isOutgoingAttachments([{ ...file, content }])).toBe(true);
});

it.each(["bad=AAAA", "A===", "AAAA=", "AAA", "AA-_", "AAA\n"])(
  "rejects malformed Base64 %j",
  (content) => {
    expect(isOutgoingAttachments([{ ...file, content }])).toBe(false);
  },
);

it("accepts the 10 MiB send boundary and rejects one more decoded byte", () => {
  const bytes = new Uint8Array(outgoingAttachmentLimit + 1);
  const atLimit = {
    ...file,
    content: bytes.subarray(0, outgoingAttachmentLimit).toBase64(),
  };
  const overLimit = { ...file, content: bytes.toBase64() };
  expect(isOutgoingAttachments([atLimit])).toBe(true);
  expect(isOutgoingAttachments([overLimit])).toBe(false);
  expect(isOutgoingAttachments([atLimit, { ...file, content: "AA==" }])).toBe(
    false,
  );
  expect(
    Schema.decodeUnknownOption(InboxSend)({
      ...draft,
      attachments: [atLimit],
    })._tag,
  ).toBe("Some");
});
