import { Html as BrowserHtml } from "effect/ui/html";
import { avatar, avatarGroup } from "@orumai/ui";
import type { View } from "effect/ui";
import type { MailPerson } from "./inbox-contract.ts";
import { normalizePersonEmail, type PersonSummary } from "./people-contract.ts";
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
  key = sender.address,
) => avatar(h, mailAvatarAppearance(person, sender), key);

export const participantTooltip = (
  name: string,
  address: string,
  aliases: readonly string[],
) => [name, address, ...aliases].filter(Boolean).join("\n") || "Unknown sender";

export const groupParticipants = (
  participants: readonly MailPerson[],
  profiles: ReadonlyMap<string, PersonSummary>,
) => {
  const groups = new Map<
    string,
    {
      addresses: [string, ...string[]];
      name: string;
      person: PersonSummary | undefined;
      appearance: MailPerson["appearance"];
    }
  >();
  for (const { address, name, appearance } of participants) {
    const email = normalizePersonEmail(address);
    const person = profiles.get(email);
    const key = person?.id ?? email;
    const participant = groups.get(key);
    if (participant) {
      participant.addresses.push(address);
      if (!participant.appearance && appearance)
        participant.appearance = appearance;
    } else
      groups.set(key, {
        addresses: [address],
        name: person?.name || name,
        person,
        appearance,
      });
  }
  return [...groups];
};

type Participant = MailPerson & {
  key: string;
  aliases: readonly string[];
  person: PersonSummary | undefined;
};

export const mailParticipantAvatars = <Message>(
  h: HtmlBuilder<Message>,
  groupId: string,
  groups: ReturnType<typeof groupParticipants>,
  picture?: (participant: Participant) => View.Content<Message>,
  limit?: number,
) =>
  groups.length > 0 &&
  avatarGroup(
    groups.map(
      ([
        key,
        {
          addresses: [address, ...aliases],
          person,
          name,
          appearance,
        },
      ]) => {
        const label = participantTooltip(name, address, aliases);
        const participant = {
          key: `${groupId}/${key}`,
          address,
          aliases,
          person,
          name,
          ...(appearance ? { appearance } : {}),
        };
        return {
          key,
          label,
          picture: picture
            ? picture(participant)
            : h.span
                .class("inbox-profile-avatar")
                .attrs({ title: label, role: "img", "aria-label": label })
                .children(mailAvatar(h, person, participant, participant.key)),
        };
      },
    ),
    h,
    "Participant profiles",
    limit,
  );
