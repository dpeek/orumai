import { alert, asyncSaveInput, button, field } from "@orumai/ui";
import type { HtmlBuilder } from "foldkit/html";
import {
  type Draft,
  Message,
  type Target,
  validationMessage,
} from "./settings-name.ts";

export const view = <Parent>(
  target: Target,
  options: {
    id: string;
    label?: string;
    draft: Draft | null;
    name: string;
    disabled?: boolean;
    readOnly?: boolean;
    blocked?: boolean;
  },
  h: HtmlBuilder<Parent>,
  emit: (message: Message) => Parent,
) => {
  const { id, draft, name } = options;
  const value = options.readOnly ? name : (draft?.value ?? name);
  const team = target._tag === "Team";
  const validation =
    !options.disabled && !options.readOnly && draft
      ? validationMessage(target, value)
      : null;
  const recovery = draft?.recovery;
  const saving = Boolean(draft?.flight);
  const action = (label: string, message: Message, disabled = false) =>
    button(
      {
        variant: "outline",
        size: "sm",
        disabled: saving || disabled,
        onClick: emit(message),
        children: [label],
      },
      h,
    );

  const validationId = `${id}-validation`;
  const recoveryId = `${id}-recovery`;
  const descriptions = [
    ...(validation ? [validationId] : []),
    ...(recovery ? [recoveryId] : []),
  ];
  const control = asyncSaveInput(
    {
      saving,
      attributes: [
        h.Id(id),
        h.Autocomplete(team ? "off" : "name"),
        h.Value(value),
        h.Disabled(Boolean(options.disabled)),
        h.Readonly(Boolean(options.readOnly)),
        h.OnInput((value) => emit(Message.Edited({ value }))),
        h.OnBlur(emit(Message.Blurred())),
        ...(validation ? [h.AriaInvalid(true)] : []),
        ...(descriptions.length
          ? [h.AriaDescribedBy(descriptions.join(" "))]
          : []),
      ],
    },
    h,
  );

  return h.div(
    [h.Class("settings-name-editor")],
    [
      options.label ? field(options.label, control, h, id) : control,
      alert(
        {
          message: validation,
          messageId: validationId,
          severity: "error",
          announcement: "alert",
        },
        h,
      ),
      ...(recovery?._tag === "Conflict" && draft
        ? [
            alert(
              {
                message: `This record changed while you were editing. Current saved name: ${draft.base.name || "(empty)"}`,
                messageId: recoveryId,
                severity: "warning",
                announcement: "alert",
              },
              h,
            ),
            h.div(
              [h.Class("settings-name-actions")],
              [
                action(
                  "Apply my edit",
                  Message.ApplyEdit(),
                  Boolean(validation || options.blocked || options.readOnly),
                ),
                action("Use saved value", Message.UseSavedValue()),
              ],
            ),
          ]
        : []),
      alert(
        {
          message: recovery?._tag === "Failed" ? recovery.error : null,
          ...(recovery?._tag === "Failed" ? { messageId: recoveryId } : {}),
          severity: "error",
          announcement: "alert",
          action:
            recovery?._tag === "Failed"
              ? action(
                  "Retry save",
                  Message.Retry(),
                  Boolean(validation || options.blocked || options.readOnly),
                )
              : undefined,
        },
        h,
      ),
    ],
  );
};
