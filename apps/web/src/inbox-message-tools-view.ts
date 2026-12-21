import {
  buttonElement as button,
  outlineIcon,
  Popover,
  PopoverPanel,
} from "@orumai/ui";
import type { Html } from "effect/ui/html";
import { fileSize } from "./file-display.ts";
import * as Attachments from "./inbox-attachments.ts";
import { dialogId as composeDialogId } from "./inbox-compose.ts";
import * as Tools from "./inbox-message-tools.ts";
import { actionMenu } from "./inbox-view-shared.ts";
import { renderSection } from "./render-section.ts";

const attachmentActions = <Message>(
  model: Tools.Model,
  { entry }: Tools.Options,
  emit: (message: Tools.Message) => Message,
  h: Html.H<Message>,
) => {
  if (!entry.attachments?.length) return undefined;
  const { popover } = model;
  const label = `Attachments (${entry.attachments.length})`;
  const buttonId = Popover.buttonId(popover.id);
  const send = (message: typeof Popover.Message.Type) =>
    emit(Tools.Message.Popover({ message }));
  return h.div.children(
    button(h, {
      variant: "ghost",
      size: "sm",
      onPress: send(
        popover.isOpen
          ? Popover.Message.RequestedClose()
          : Popover.Message.RequestedOpen(),
      ),
    })
      .attrs({
        id: buttonId,
        "aria-label": label,
        title: label,
        "aria-expanded": popover.isOpen ? "true" : "false",
        "aria-controls": popover.id,
      })
      .children(
        outlineIcon(h, [
          "m21 11-9 9a6 6 0 0 1-8.5-8.5l9-9a4 4 0 0 1 5.7 5.7l-9 9a2 2 0 0 1-2.8-2.8l8.5-8.5",
        ]),
        h.span
          .attr("aria-hidden", "true")
          .children(String(entry.attachments.length)),
      ),
    PopoverPanel(h, {
      props: {
        panelId: popover.id,
        anchorId: buttonId,
        label,
        labelledBy: "",
        open: popover.isOpen,
        placement: "bottom-end",
        topLayer: true,
        backdrop: false,
        panelClassName: "",
        compact: false,
        focusSelector: "",
        focusPanel: true,
        sideOffset: 6,
      },
      slots: {
        content: h.section
          .class("inbox-attachments")
          .attr("aria-label", "Attachments")
          .children(
            h.ul.children(
              entry.attachments.map((attachment) =>
                h.li.key(String(attachment.part)).children(
                  h.div
                    .class("inbox-attachment-details")
                    .children(
                      h.strong.children(attachment.name),
                      h.span.children(
                        attachment.preview
                          ? fileSize(attachment.size)
                          : `${fileSize(attachment.size)} · Preview unavailable`,
                      ),
                    ),
                  button(h, {
                    variant: "ghost",
                    size: "icon-sm",
                    props: { disabled: !attachment.preview },
                    onPress: emit(
                      Tools.Message.Attachment({
                        message: Attachments.Message.Opened({
                          id: entry.id,
                          part: attachment.part,
                        }),
                      }),
                    ),
                  })
                    .attrs({
                      "aria-label": attachment.preview
                        ? `Preview ${attachment.name}`
                        : `Preview unavailable for ${attachment.name}`,
                      title: attachment.preview
                        ? `Preview ${attachment.name}`
                        : "Preview unavailable for this file type",
                      "aria-haspopup": "dialog",
                      "aria-controls": Attachments.initial.dialog.id,
                    })
                    .children(
                      outlineIcon(h, [
                        "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z",
                        "M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
                      ]),
                    ),
                  Attachments.downloadButton(
                    h,
                    attachment,
                    model.downloadRequest !== null,
                    emit(
                      Tools.Message.DownloadAttachment({
                        part: attachment.part,
                      }),
                    ),
                  ),
                ),
              ),
            ),
          ),
      },
      onEmit: {
        CloseRequested: ({ focusLeft }) =>
          send(
            focusLeft
              ? Popover.Message.BlurredPanel()
              : Popover.Message.RequestedClose(),
          ),
      },
    }),
  );
};

export const messageTools = <Message>(
  model: Tools.Model,
  options: Tools.Options,
  emit: (message: Tools.Message) => Message,
  h: Html.H<Message>,
) => {
  const items = Tools.items(model, options);
  const attachments = attachmentActions(model, options, emit, h);
  if (!items.length && !attachments && !options.canReply) return undefined;
  return h.div
    .key(Tools.targetKey(options.target))
    .class("inbox-message-tools")
    .children(
      attachments,
      options.canReply &&
        button(h, {
          variant: "ghost",
          size: "icon-sm",
          onPress: emit(Tools.Message.Reply()),
        })
          .attrs({
            id: Tools.composeTrigger(model, options.target, "reply"),
            title: "Reply",
            "aria-label": "Reply",
            "aria-haspopup": "dialog",
            "aria-controls": composeDialogId,
          })
          .children(
            outlineIcon(h, ["m10 7-5 5 5 5", "M5 12h9a5 5 0 0 1 5 5v2"]),
          ),
      actionMenu(h, {
        id: Tools.messageMenuId(model, options.target),
        open: model.menu.isOpen,
        label: "Message actions",
        items,
        emit: (message) => emit(Tools.Message.Menu({ message })),
      }),
    );
};

export const messageToolFeedback = <Message>(
  model: Tools.Model,
  options: Tools.Options,
  emit: (message: Tools.Message) => Message,
  h: Html.H<Message>,
) => {
  const attachments = options.entry.attachments;
  return [
    model.downloadError &&
      !model.attachment.dialog.isOpen &&
      h.p.attr("role", "alert").children(model.downloadError),
    attachments?.length
      ? renderSection(h, {
          slotId: Tools.targetKey(options.target),
          view: Attachments.previewView,
          model: {
            ...options.target,
            attachments,
            state: model.attachment,
            triggerId: Popover.buttonId(model.popover.id),
            busy: model.downloadRequest !== null,
            error: model.downloadError,
          },
          toParentMessage: (message) =>
            emit(Tools.Message.Attachment({ message })),
        })
      : undefined,
  ];
};
