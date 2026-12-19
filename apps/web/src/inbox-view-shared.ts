import { DropdownMenu as Menu, ellipsisIconPaths } from "@orumai/ui";
import { avatar, avatarGroup, DropdownMenu } from "@orumai/ui/effect";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { MailPerson } from "./inbox-contract.ts";
import { Message } from "./inbox.ts";
import { mailAvatarAppearance } from "./mail-avatar.ts";
import {
  normalizePersonEmail,
  PersonEmail,
  type PersonMatch,
  type PersonSummary,
} from "./people-contract.ts";
import { dialogId as personDialogId } from "./people.ts";

export const Event = UiSchema.TaggedEnum({ Interacted: { message: Message } });
export const interact = (message: Message) => Event.Interacted({ message });
export type H = Html.H<typeof Event.Type>;

export const actionMenu = (
  h: H,
  {
    id,
    open,
    label,
    items,
    disabled,
    rowLinkId,
    emit,
  }: {
    id: string;
    open: boolean;
    label: string;
    items: readonly Menu.Item<string>[];
    disabled?: boolean;
    rowLinkId?: string;
    emit: (message: typeof Menu.Message.Type) => Message;
  },
) =>
  items.length
    ? DropdownMenu(h, {
        key: id,
        props: {
          menuId: id,
          label,
          open,
          contextLabel: null,
          rowLinkId: rowLinkId ?? null,
          hideRowTrigger: rowLinkId !== undefined,
          triggerSize: rowLinkId ? "icon" : "icon-sm",
          triggers: [{ label, iconPaths: ellipsisIconPaths }],
          content: {
            items,
            options: { side: "bottom", align: "end", disabled },
          },
        },
        onEmit: {
          Opened: () => interact(emit(Menu.Message.Opened())),
          Closed: ({ focusLeft }) =>
            interact(emit(Menu.Message.Closed({ focusLeft }))),
          Picked: ({ action }) =>
            interact(emit(Menu.Message.SelectedItem({ item: action }))),
          Submenu: () => undefined,
        },
      })
    : undefined;

export const participantTooltip = (
  name: string,
  address: string,
  aliases: readonly string[],
) => [name, address, ...aliases].filter(Boolean).join("\n") || "Unknown sender";

export const findProfiles = (matches: readonly PersonMatch[] | undefined) =>
  new Map(matches?.map(({ email, person }) => [email, person]));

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

const isPersonEmail = Schema.is(PersonEmail);

export const profileAvatar = (
  h: H,
  {
    key,
    address,
    person,
    name,
    aliases = [],
    appearance,
    editLabel,
    canLinkSender,
  }: {
    key: string;
    address: string;
    person: PersonSummary | undefined;
    name: string;
    aliases?: readonly string[];
    appearance?: MailPerson["appearance"];
    editLabel?: string;
    canLinkSender?: boolean;
  },
) => {
  const tooltip = participantTooltip(name, address, aliases);
  const picture = avatar(
    h,
    mailAvatarAppearance(person, {
      address,
      name,
      ...(appearance ? { appearance } : {}),
    }),
    key,
  );
  return editLabel && isPersonEmail(address)
    ? h.button
        .attr("type", "button")
        .class("inbox-profile-avatar")
        .attrs({
          "data-slot": "button",
          title: tooltip,
          "aria-label": editLabel,
          "aria-haspopup": "dialog",
          "aria-controls": personDialogId,
        })
        .on("click", () =>
          interact(
            Message.RequestedPerson({
              address,
              name,
              ...(canLinkSender ? { canLinkSender } : {}),
              ...(!person && appearance?.kind === "service"
                ? {
                    suggestedCompany: true,
                    ...(appearance.domain
                      ? { suggestedDomain: appearance.domain }
                      : {}),
                  }
                : {}),
            }),
          ),
        )
        .children(picture)
    : h.span
        .class("inbox-profile-avatar")
        .attrs({ title: tooltip, role: "img", "aria-label": tooltip })
        .children(picture);
};

export const participantAvatars = (
  h: H,
  groupId: string,
  groups: ReturnType<typeof groupParticipants>,
  readOnly: boolean,
  noiseSender?: string,
  limit?: number,
) =>
  avatarGroup(
    groups.map(
      ([
        key,
        {
          addresses: [address, ...aliases],
          name,
          person,
          appearance,
        },
      ]) => ({
        key,
        label: participantTooltip(name, address, aliases),
        picture: profileAvatar(h, {
          key: `${groupId}/${key}`,
          address,
          person,
          name,
          aliases,
          appearance,
          editLabel: readOnly
            ? undefined
            : `Edit participant profile for ${address}`,
          canLinkSender: normalizePersonEmail(address) === noiseSender,
        }),
      }),
    ),
    h,
    "Participant profiles",
    limit,
  );
