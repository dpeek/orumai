import {
  DetailToolbar,
  DropdownMenu,
  mailIconPaths,
  ToolbarAction,
} from "@orumai/ui";
import { Schema } from "effect";
import type { Html } from "effect/ui/html";
import { archiveItem } from "./inbox.ts";
import { actionMenu } from "./inbox-view-shared.ts";
import { detailNavigation } from "./workspace.ts";

export const ConversationActions = Schema.Struct({
  menu: DropdownMenu.Model,
  archived: Schema.NullOr(Schema.Boolean),
  busy: Schema.Boolean,
  disabled: Schema.optionalKey(Schema.Boolean),
  items: Schema.Array(
    Schema.Struct({
      action: Schema.String,
      label: Schema.String,
      iconPaths: Schema.optionalKey(Schema.Array(Schema.String)),
      disabled: Schema.optionalKey(Schema.Boolean),
      destructive: Schema.optionalKey(Schema.Boolean),
    }),
  ),
});

export const conversationDetailToolbar = <Message>(
  {
    actions,
    split,
    backLabel,
    back,
    archive,
    emit,
    openInMail,
  }: {
    actions: typeof ConversationActions.Type;
    split: boolean;
    backLabel: string;
    back: Message;
    archive: Message;
    emit: (message: typeof DropdownMenu.Message.Type) => Message;
    openInMail?: string | null;
  },
  h: Html.H<Message>,
) => {
  const primary =
    actions.archived === null
      ? undefined
      : archiveItem(actions.archived, actions.busy);
  return DetailToolbar(
    {
      label: "Conversation actions",
      navigation: detailNavigation(split, backLabel, back, h),
      secondary: [
        openInMail &&
          ToolbarAction(
            {
              key: "open-in-mail",
              href: openInMail,
              label: "Open in Mail",
              iconPaths: mailIconPaths,
              variant: "outline",
            },
            h,
          ),
      ],
      primary:
        primary &&
        ToolbarAction(
          {
            key: "archive",
            label: primary.label,
            iconPaths: primary.iconPaths ?? [],
            variant: "primary",
            pending: actions.busy,
            disabled: actions.disabled,
            onPress: archive,
          },
          h,
        ),
      more: actionMenu(h, {
        id: actions.menu.id,
        open: actions.menu.isOpen,
        label: "More conversation actions",
        title: "More conversation actions",
        disabled: actions.busy || actions.disabled,
        items: actions.items,
        emit,
      }),
    },
    h,
  );
};
