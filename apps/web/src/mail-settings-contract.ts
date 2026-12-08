import { MailboxId } from "@orumai/core/mail-import";
import { Schema } from "effect";
import { normalizePersonEmail, PersonEmail } from "./people-contract.ts";
import { settingsSectionPath } from "./settings-route.ts";

export const mailSettingsPath = settingsSectionPath("mail");
export const mailSettingsApiPath = "/api/mail-settings";
export const mailboxesApiPath = `${mailSettingsApiPath}/mailboxes`;
export const mailboxSendingApiPath = `${mailSettingsApiPath}/sending`;
export const inboundRoutesApiPath = `${mailSettingsApiPath}/routes`;
export const mailboxAssignmentsPath =
  `${mailSettingsApiPath}/assignments` as const;
export const mailboxAssignmentsApiPath = (accountId: string) =>
  `${mailboxAssignmentsPath}/${encodeURIComponent(accountId)}` as const;

export const mailDomains = [
  "dpeek.com",
  "orumai.app",
  "winterpeek.com",
] as const;
export const defaultMailboxId = "personal";
export const retiredMailAddress = "mail@app.dpeek.com";

export const Mailbox = Schema.Struct({
  id: MailboxId,
  name: Schema.String,
  address: Schema.NullOr(PersonEmail),
});
export type Mailbox = typeof Mailbox.Type;
export const Mailboxes = Schema.Struct({ mailboxes: Schema.Array(Mailbox) });
const ReceivingDomain = Schema.Literals(mailDomains);
export const NewMailbox = Schema.Struct({
  name: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  domain: ReceivingDomain,
});

const isPersonEmail = Schema.is(PersonEmail);
export const exactInboundAddress = (name: string, domain: string) => {
  const local = name.trim();
  const address = normalizePersonEmail(`${local}@${domain}`);
  return local.length <= 64 &&
    !/[@*]/u.test(local) &&
    mailDomains.some((configured) => configured === domain) &&
    isPersonEmail(address)
    ? address
    : null;
};

export const MailSettingsMailbox = Schema.Struct({
  ...Mailbox.fields,
  sendingEnabled: Schema.Boolean,
});

export const MailSettings = Schema.Struct({
  domains: Schema.Array(ReceivingDomain),
  sendingDomains: Schema.Array(ReceivingDomain),
  mailboxes: Schema.Array(MailSettingsMailbox),
});

export const MailboxSendingUpdate = Schema.Struct({
  address: PersonEmail,
  enabled: Schema.Boolean,
});

export const AssignableMailbox = Schema.Struct({
  id: MailboxId,
  address: PersonEmail,
  sendAvailable: Schema.Boolean,
  signInProtected: Schema.Boolean,
});
export const MailboxGrant = Schema.Struct({
  mailboxId: MailboxId,
  canRead: Schema.Boolean,
  canSendAs: Schema.Boolean,
  canManage: Schema.Boolean,
});
export type MailboxGrant = typeof MailboxGrant.Type;
export const MailboxAssignments = Schema.Struct({
  mailboxes: Schema.Array(AssignableMailbox),
  grants: Schema.Array(MailboxGrant),
});
export type MailboxAssignments = typeof MailboxAssignments.Type;

export const mailboxParameter = "mailbox";

export const mailboxUrl = (path: string, mailboxId: string | null) => {
  if (mailboxId === null) return path;
  const [location = "", fragment] = path.split("#", 2);
  return (
    location +
    (location.includes("?") ? "&" : "?") +
    new URLSearchParams({ [mailboxParameter]: mailboxId }) +
    (fragment === undefined ? "" : `#${fragment}`)
  );
};
