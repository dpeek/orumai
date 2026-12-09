import { alert, button, field, input } from "@orumai/ui";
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
  const value = draft?.value ?? name;
  const team = target._tag === "Team";
  const validation =
    !options.disabled && draft ? validationMessage(target, value) : null;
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

  const control = input(
    [
      h.Id(id),
      h.Autocomplete(team ? "off" : "name"),
      h.Value(value),
      h.Disabled(Boolean(options.disabled)),
      h.Readonly(Boolean(options.readOnly)),
      h.OnInput((value) => emit(Message.Edited({ value }))),
      h.OnBlur(emit(Message.Flush())),
      ...(validation
        ? [h.AriaInvalid(true), h.AriaDescribedBy(`${id}-validation`)]
        : []),
    ],
    h,
  );

  return h.div(
    [h.Class("settings-name-editor")],
    [
      options.label ? field(options.label, control, h) : control,
      h.p([h.Role("status")], [saving ? "Saving…" : ""]),
      alert(
        {
          message: validation,
          messageId: `${id}-validation`,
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
          severity: "error",
          announcement: "alert",
          action:
            recovery?._tag === "Failed"
              ? action(
                  "Retry save",
                  Message.Retry(),
                  Boolean(validation || options.blocked),
                )
              : undefined,
        },
        h,
      ),
    ],
  );
};
