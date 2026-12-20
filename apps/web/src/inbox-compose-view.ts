import {
  ModalDialog,
  alert,
  buttonElement as button,
  dialogFooterClassName,
  field,
  fieldClassNames,
  fileInput,
  inputClassName,
  nativeSelect,
} from "@orumai/ui";
import type { Html } from "effect/ui/html";
import { dialogId, fileInputId, Message, type Model } from "./inbox-compose.ts";
import { inboxComposeLimits } from "./inbox-contract.ts";
import { senderOptions } from "./inbox-send.ts";
import { mailEditor } from "./mail-editor-contract.ts";

const composeTitle = (reply: Model["reply"]) => {
  if (reply?.mode === "forward") return "Forward";
  if (reply?.mode === "reply-all") return "Reply all";
  return reply ? "Reply" : "New email";
};

export const composeView = <Parent>(
  model: Model,
  h: Html.H<Parent>,
  emit: (message: typeof Message.Type) => Parent,
) => {
  const { reply, open, triggerId } = model;
  const pending = model.request !== null;
  const preparing = model.loadingFiles !== null;
  const busy = pending || preparing;
  const senders = model.senders ?? [];
  const from = model.from ?? "";
  const senderReady = senders.includes(from);
  const focusMessage = reply !== null && reply.mode !== "forward";
  const headerField = (name: keyof Model["headers"], label: string) => {
    const recipient = name !== "subject";
    return field(
      label,
      h.input
        .class(inputClassName)
        .attrs({
          "data-slot": "input",
          name,
          type: recipient ? "email" : "text",
          multiple: recipient ? "" : undefined,
          maxlength: String(
            recipient ? inboxComposeLimits.to : inboxComposeLimits.subject,
          ),
          required: name !== "cc" ? "" : undefined,
          readonly: pending ? "" : undefined,
          autofocus: name === "to" && !focusMessage ? "" : undefined,
        })
        .value(model.headers[name])
        .on("input", ({ value }) => emit(Message.EditedHeader({ field: name, value }))),
      h,
    );
  };
  const removeButton = (name: string, message: typeof Message.Type) =>
    button(h, {
      variant: "ghost",
      size: "sm",
      props: { disabled: busy },
      onPress: emit(message),
    })
      .attr("aria-label", `Remove ${name}`)
      .children("Remove");
  const attachments = [
    ...model.attachments.map((file, index) =>
      h.li.children(
        h.span.children(file.filename),
        removeButton(file.filename, Message.RemovedFile({ index })),
      ),
    ),
    ...(reply?.forwarded ?? []).map((file) =>
      h.li
        .key(`forwarded-${file.part}`)
        .children(
          h.span.children(file.name),
          removeButton(
            file.name,
            Message.RemovedForwarded({ part: file.part }),
          ),
        ),
    ),
  ];

  return ModalDialog(h, {
    key: dialogId,
    props: {
      config: {
        id: dialogId,
        open,
        title: composeTitle(reply),
        ...(triggerId ? { triggerId } : {}),
        size: "wide",
        pending,
        showCloseButton: false,
      },
    },
    onEmit: ({ _tag }) =>
      _tag === "Dismissed" ? emit(Message.Dismissed()) : undefined,
    slots: {
      headerActions: null,
      content: h.div.class("inbox-compose-content").children(
        reply &&
          reply.mode !== "forward" &&
          !reply.threaded &&
          h.p.children(
            "This email has no usable Message-ID. Mail apps may show the reply separately.",
          ),
        reply &&
          !reply.text &&
          h.p.children("There is no text preview to quote."),
        h.form
          .class("inbox-compose-form")
          .attr("method", "post")
          .on("submit", emit(Message.Submitted()), { preventDefault: "always" })
          .children(
            nativeSelect(
              {
                label: "From",
                value: senderReady ? from : "",
                options: senderOptions(senders, model.from),
                disabled: pending || senders.length === 0,
                onChange: (from) => emit(Message.ChangedSender({ from })),
              },
              h,
            ),
            model.loadingSenders
              ? h.p.attr("role", "status").children("Loading senders…")
              : model.senders === null &&
                  button(h, {
                    variant: "outline",
                    onPress: emit(Message.RequestedSenders()),
                  }).children("Could not load senders. Retry"),
            headerField("to", "To"),
            headerField("cc", "Cc"),
            headerField("subject", "Subject"),
            h.div
              .class(fieldClassNames.root)
              .attr("data-slot", "field")
              .children(
                h.span
                  .class(fieldClassNames.label)
                  .attr("data-slot", "field-label")
                  .children("Message"),
                mailEditor(h)
                  .attrs({
                    name: "body",
                    tabindex: focusMessage ? "-1" : undefined,
                    autofocus: focusMessage ? "" : undefined,
                  })
                  .label("Message")
                  .prop("value", model.body)
                  .readOnly(pending)
                  .on("body-edited", (body) =>
                    emit(Message.EditedBody({ body })),
                  ),
              ),
            fileInput(
              {
                id: fileInputId,
                label: "Attach files (10 MB total)",
                multiple: true,
                disabled: pending,
                pending: preparing,
                error: model.fileError,
                onChange: emit(Message.PickedFiles()),
              },
              h,
            ),
            attachments.length > 0 && h.ul.class("inbox-compose-attachments").children(attachments),
            alert(
              {
                message:
                  model.error ??
                  (model.senders && !senderReady
                    ? senders.length
                      ? model.from
                        ? "Choose another From address."
                        : "Choose a From address."
                      : "No From addresses are available."
                    : null),
                severity: "error",
                announcement: "alert",
              },
              h,
            ),
            h.div
              .class(dialogFooterClassName)
              .attr("data-slot", "dialog-footer")
              .children(
                button(h, {
                  variant: "outline",
                  props: { disabled: pending },
                  onPress: emit(Message.Dismissed()),
                }).children("Cancel"),
                button(h, {
                  props: {
                    type: "submit",
                    disabled:
                      busy || Boolean(model.loadingSenders) || !senderReady,
                    focusableWhenDisabled: true,
                  },
                }).children(pending ? "Sending…" : "Send"),
              ),
          ),
      ),
    },
  });
};
