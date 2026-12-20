import * as Ui from "@orumai/ui";
import type { Html } from "effect/ui/html";
import {
  type Draft,
  Message,
  type Target,
  validationMessage,
} from "./settings-name.ts";

type Options = {
  id: string;
  label?: string;
  draft: Draft | null;
  name: string;
  disabled?: boolean;
  readOnly?: boolean;
  blocked?: boolean;
};

const editorState = (target: Target, options: Options) => {
  const { id, draft, name } = options;
  const value = options.readOnly ? name : (draft?.value ?? name);
  const validation =
    !options.disabled && !options.readOnly && draft
      ? validationMessage(target, value)
      : null;
  const recovery = draft?.recovery;
  const saving = Boolean(draft?.flight);
  const validationId = `${id}-validation`;
  const recoveryId = `${id}-recovery`;
  const descriptions = [
    ...(validation ? [validationId] : []),
    ...(recovery ? [recoveryId] : []),
  ];
  return {
    value,
    validation,
    recovery,
    saving,
    validationId,
    recoveryId,
    describedBy: descriptions.join(" ") || undefined,
    autocomplete: target._tag === "Workspace" ? "off" : "name",
    blocked: Boolean(validation || options.blocked || options.readOnly),
    conflict:
      recovery?._tag === "Conflict" && draft
        ? `This record changed while you were editing. Current saved name: ${draft.base.name || "(empty)"}`
        : null,
  } as const;
};

export const effectView = <Parent>(
  target: Target,
  options: Options,
  h: Html.H<Parent>,
  emit: (message: Message) => Parent,
) => {
  const {
    value,
    validation,
    recovery,
    saving,
    validationId,
    recoveryId,
    describedBy,
    autocomplete,
    blocked,
    conflict,
  } = editorState(target, options);
  const action = (label: string, message: Message, disabled = false) =>
    Ui.buttonElement(h, {
      variant: "outline",
      size: "sm",
      props: { disabled: saving || disabled },
      onPress: emit(message),
    }).children(label);
  const control = Ui.asyncSaveInput(
    h,
    h.input
      .attrs({
        id: options.id,
        autocomplete,
        readonly: options.readOnly ? "" : undefined,
        "aria-invalid": validation ? "true" : undefined,
        "aria-describedby": describedBy,
      })
      .value(value)
      .disabled(Boolean(options.disabled))
      .on("input", ({ value }) => emit(Message.Edited({ value })))
      .on("blur", emit(Message.Blurred())),
    saving,
  );
  return h.div.class("settings-name-editor").children(
    options.label
      ? h.div
          .class(Ui.fieldClassNames.root)
          .attr("data-slot", "field")
          .children(
            h.label
              .class(Ui.fieldClassNames.label)
              .attrs({ for: options.id, "data-slot": "field-label" })
              .children(options.label),
            control,
          )
      : control,
    Ui.alert(
      {
        message: validation,
        messageId: validationId,
        severity: "error",
        announcement: "alert",
      },
      h,
    ),
    conflict
      ? [
          Ui.alert(
            {
              message: conflict,
              messageId: recoveryId,
              severity: "warning",
              announcement: "alert",
            },
            h,
          ),
          h.div
            .class("settings-name-actions")
            .children(
              action("Apply my edit", Message.ApplyEdit(), blocked),
              action("Use saved value", Message.UseSavedValue()),
            ),
        ]
      : undefined,
    Ui.alert(
      {
        message: recovery?._tag === "Failed" ? recovery.error : null,
        messageId: recovery?._tag === "Failed" ? recoveryId : undefined,
        severity: "error",
        announcement: "alert",
        action:
          recovery?._tag === "Failed"
            ? action("Retry save", Message.Retry(), blocked)
            : undefined,
      },
      h,
    ),
  );
};
