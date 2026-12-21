import {
  DropdownMenu as Menu,
  ellipsisIconPaths,
  ActionMenu as DropdownMenu,
} from "@orumai/ui";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { MailPerson } from "./inbox-contract.ts";
import { Message } from "./inbox.ts";
import {
  mailAvatar,
  participantTooltip,
  mailParticipantAvatars,
  type groupParticipants,
} from "./mail-avatar.ts";
import {
  normalizePersonEmail,
  PersonEmail,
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
    fullSize,
    emit,
  }: {
    id: string;
    open: boolean;
    label: string;
    items: readonly Menu.Item<string>[];
    disabled?: boolean;
    rowLinkId?: string;
    fullSize?: boolean;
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
          triggerSize: rowLinkId || fullSize ? "icon" : "icon-sm",
          triggers: [
            {
              label,
              iconPaths: ellipsisIconPaths,
              ...(fullSize ? { title: label } : {}),
            },
          ],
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
  const picture = mailAvatar(
    h,
    person,
    { address, name, ...(appearance ? { appearance } : {}) },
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
  mailParticipantAvatars(
    h,
    groupId,
    groups,
    ({ address, aliases, name, person, appearance, key }) =>
      profileAvatar(h, {
        key,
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
    limit,
  );
