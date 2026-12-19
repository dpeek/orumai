import { Html as BrowserHtml } from "effect/ui/html";
import { avatar } from "@orumai/ui/effect";
import type { MailPerson } from "./inbox-contract.ts";
import type { PersonSummary } from "./people-contract.ts";
import { profileInitials } from "./people.ts";
import { contactImage } from "./contact-image.ts";
import { websiteIconPath } from "./website-icon-host.ts";

type HtmlBuilder<Message> = BrowserHtml.H<Message>;

export const mailAvatarAppearance = (
  person: PersonSummary | undefined,
  sender: MailPerson,
) => {
  const contact = contactImage(person);
  const service = !person && sender.appearance?.kind === "service";
  const domain = service ? sender.appearance?.domain : undefined;
  return {
    variant:
      contact.company || service ? ("square" as const) : ("round" as const),
    fallback: profileInitials(person?.name || sender.name, sender.address),
    src: domain ? websiteIconPath(domain) : contact.src,
    fit: contact.fit,
  };
};

export const mailAvatar = <Message>(
  h: HtmlBuilder<Message>,
  person: PersonSummary | undefined,
  sender: MailPerson,
) => avatar(h, mailAvatarAppearance(person, sender), sender.address);
