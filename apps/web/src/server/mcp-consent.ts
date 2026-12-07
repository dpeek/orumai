import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { linksReadScope, linksWriteScope } from "@orumai/core/links";
import { OAuthServer } from "@yielded/auth";
import { Effect, Layer } from "effect";
import {
  calendarReadScope,
  contactsReadScope,
  filesReadScope,
  mailReadScope,
  mailSendScope,
  mailTriageScope,
  mcpSwitchAccountPath,
  tasksReadScope,
  tasksWriteScope,
} from "../mcp-access-contract.ts";
import { ownerId } from "./auth.ts";
import {
  escapeHtml,
  readConnectionAccount,
  renderConnectionPage,
} from "./connection-page.ts";

const scopeLabels = new Map<string, string>([
  [linksReadScope, "Read your saved links"],
  [linksWriteScope, "Save and delete your links"],
  [tasksReadScope, "Read your tasks, screenshots, and tags"],
  [
    tasksWriteScope,
    "Create, edit, and delete your tasks and create reusable tags",
  ],
  [mailReadScope, "Search and read your mail and attachment details"],
  [mailSendScope, "Send email and reply from your Orumai mailbox"],
  [
    mailTriageScope,
    "Mark mail read or unread and archive or move conversations back to Inbox",
  ],
  [filesReadScope, "Search and read your uploaded files and their tags"],
  [contactsReadScope, "Search and read your contacts and company details"],
  [calendarReadScope, "Read your calendars and event details"],
]);

export const renderMcpConsent = (
  consent: OAuthServer.Consent,
  account?: Awaited<ReturnType<typeof readConnectionAccount>>,
) => {
  const callback = new URL(consent.redirectUri);
  const clientHost = consent.registered
    ? ""
    : `<div><dt>Client</dt><dd>${escapeHtml(new URL(consent.clientId).hostname)}</dd></div>`;
  const permissions = consent.scopes
    .map((scope) => {
      const label =
        scope === mailTriageScope && consent.subjectId !== ownerId
          ? "Archive conversations or move them back to Inbox in shared mailboxes where you have Read and Manage shared mail access"
          : (scopeLabels.get(scope) ?? scope);
      return `<li>${escapeHtml(label)}</li>`;
    })
    .join("");

  return renderConnectionPage({
    title: `Connect ${consent.clientName}`,
    account,
    content: `
      <section aria-labelledby="connection-permissions">
        <h2 id="connection-permissions">Requested access</h2>
        <ul class="connection-permissions">${permissions}</ul>
      </section>
      <dl class="connection-details">
        ${clientHost}
        <div><dt>Resource</dt><dd>${escapeHtml(consent.resource)}</dd></div>
        <div><dt>Returns to</dt><dd>${escapeHtml(callback.host)}</dd></div>
      </dl>
      ${callback.protocol === "http:" ? "<p>A local application will receive this authorization. Only connect if you started this request.</p>" : ""}
      <form class="connection-actions" method="post" action="${escapeHtml(consent.action)}">
        <input type="hidden" name="csrf" value="${escapeHtml(consent.csrf)}">
        <button class="connection-button connection-secondary" name="decision" value="deny">Decline</button>
        <button class="connection-button connection-primary" name="decision" value="approve">Connect</button>
      </form>
      <p><a href="${mcpSwitchAccountPath}">Use another account</a></p>`,
  });
};

export const mcpConsentRenderer = (db: WorkerEnv["DB"]) =>
  Layer.succeed(OAuthServer.ConsentRenderer, {
    render: (consent) =>
      Effect.tryPromise({
        try: () => readConnectionAccount(db, consent.subjectId),
        catch: () => OAuthServer.Unavailable.make({}),
      }).pipe(Effect.map((account) => renderMcpConsent(consent, account))),
  });
