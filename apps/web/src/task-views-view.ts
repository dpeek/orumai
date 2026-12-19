import { button, Dialog, field, input } from "@orumai/ui";
import type { HtmlBuilder } from "foldkit/html";
import { taskTitleLimit } from "./tasks-contract.ts";
import * as Views from "./task-views.ts";
import { type Message, toViewMessage } from "./tasks.ts";

export const renameTaskViewDialog = (
  model: Views.Model,
  h: HtmlBuilder<Message>,
) => {
  const rename = model.rename;
  const pending = rename !== null && model.writes[rename.view.id] !== undefined;
  const close = toViewMessage(
    Views.Message.GotDialog({ message: Dialog.Message.RequestedClose() }),
  );
  return Dialog.view(
    {
      model: model.dialog,
      title: "Rename view",
      pending,
      showCloseButton: !pending,
      toParentMessage: (message) =>
        toViewMessage(Views.Message.GotDialog({ message })),
      content: (initialFocus) =>
        rename
          ? h.form(
              [h.OnSubmit(toViewMessage(Views.Message.SubmittedName()))],
              [
                field(
                  "View name",
                  input<Message>(
                    [
                      ...initialFocus,
                      h.Id("rename-task-view-name"),
                      h.Type("text"),
                      h.Required(true),
                      h.Maxlength(taskTitleLimit),
                      h.Readonly(pending),
                      h.Value(rename.name),
                      h.AriaInvalid(rename.error !== null),
                      ...(rename.error
                        ? [h.AriaDescribedBy("rename-task-view-error")]
                        : []),
                      h.OnInput((name) =>
                        toViewMessage(Views.Message.ChangedName({ name })),
                      ),
                    ],
                    h,
                  ),
                  h,
                ),
                ...(rename.error
                  ? [
                      h.p(
                        [h.Id("rename-task-view-error"), h.Role("alert")],
                        [rename.error],
                      ),
                    ]
                  : []),
                Dialog.footer(
                  [
                    button(
                      {
                        variant: "ghost",
                        onClick: close,
                        disabled: pending,
                        children: ["Cancel"],
                      },
                      h,
                    ),
                    button(
                      {
                        type: "submit",
                        disabled: pending,
                        focusableWhenDisabled: true,
                        children: [pending ? "Saving…" : "Save"],
                      },
                      h,
                    ),
                  ],
                  h,
                ),
              ],
            )
          : h.empty,
    },
    h,
  );
};
