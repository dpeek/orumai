import { expect, it } from "@effect/vitest";
import { linksReadScope, linksWriteScope } from "@orumai/core/links";
import { Schema } from "@yielded/auth";
import {
  calendarReadScope,
  contactsReadScope,
  filesReadScope,
  mailReadScope,
  mailSendScope,
  mailTriageScope,
  tasksReadScope,
  tasksWriteScope,
} from "../mcp-access-contract.ts";
import { renderMcpConsent } from "./mcp-consent.ts";

it("escapes consent metadata and preserves the approval form", () => {
  const consent = {
    clientName: '<img src=x onerror="alert(1)">',
    clientId: "https://chatgpt.com/oauth/codex/client.json",
    registered: false,
    subjectId: Schema.SubjectId.make("owner"),
    resource: "https://orumai.app/mcp",
    scopes: [
      linksReadScope,
      linksWriteScope,
      tasksReadScope,
      tasksWriteScope,
      filesReadScope,
      contactsReadScope,
      calendarReadScope,
      mailReadScope,
      mailSendScope,
      mailTriageScope,
      "<custom>",
    ],
    redirectUri: "http://127.0.0.1:55162/callback",
    action: "/oauth/mcp/authorize",
    loginPath: "/connect/mcp",
    csrf: 'token"&',
  };
  const html = renderMcpConsent(consent);

  expect(html).not.toContain("<img");
  expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  expect(html).toContain("Read your saved links");
  expect(html).toContain("Save and delete your links");
  expect(html).toContain("Read your tasks, screenshots, and tags");
  expect(html).toContain("Search and read your uploaded files and their tags");
  expect(html).toContain("Search and read your contacts and company details");
  expect(html).toContain("Read your calendars and event details");
  expect(html).toContain(
    "Create, edit, and delete your tasks and create reusable tags",
  );
  expect(html).toContain("Search and read your mail and attachment details");
  expect(html).toContain("Send email and reply from your Orumai mailbox");
  expect(html).toContain(
    "Mark mail read or unread and archive or move conversations back to Inbox",
  );
  expect(html).toContain("&lt;custom&gt;");
  expect(html).toContain('method="post" action="/oauth/mcp/authorize"');
  expect(html).toContain('name="csrf" value="token&quot;&amp;"');
  expect(html).toContain('name="decision" value="approve"');
  expect(html).toContain('name="decision" value="deny"');
  expect(html).toContain("127.0.0.1:55162");

  const invited = renderMcpConsent({
    ...consent,
    subjectId: Schema.SubjectId.make("invited"),
    scopes: [mailTriageScope],
  });
  expect(invited).toContain(
    "Archive conversations or move them back to Inbox in shared mailboxes where you have Read and Manage shared mail access",
  );
  expect(invited).not.toContain("Mark mail read or unread");
});
