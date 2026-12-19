import { Html as BrowserHtml } from "effect/ui/html";
import {
  attribute,
  booleanAttribute,
  property,
  listen,
} from "@orumai/ui/view-attributes";
import { button, Dialog, field, input } from "@orumai/ui";
import { taskTitleLimit } from "./tasks-contract.ts";
import * as Views from "./task-views.ts";
import { type Message, toViewMessage } from "./tasks.ts";

type HtmlBuilder<Message> = BrowserHtml.H<Message>;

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
          ? h.form
              .on("submit", toViewMessage(Views.Message.SubmittedName()))
              .children([
                field(
                  "View name",
                  input<Message>(
                    [
                      ...initialFocus,
                      attribute("id", "rename-task-view-name"),
                      attribute("type", "text"),
                      booleanAttribute("required", true),
                      attribute("maxlength", taskTitleLimit),
                      booleanAttribute("readonly", pending),
                      property("value", rename.name),
                      attribute("aria-invalid", rename.error !== null),
                      ...(rename.error
                        ? [
                            attribute(
                              "aria-describedby",
                              "rename-task-view-error",
                            ),
                          ]
                        : []),
                      listen("input", ({ value }: { value: string }) =>
                        ((name) =>
                          toViewMessage(Views.Message.ChangedName({ name })))(
                          value,
                        ),
                      ),
                    ],
                    h,
                  ),
                  h,
                ),
                ...(rename.error
                  ? [
                      h.p
                        .attr("id", "rename-task-view-error")
                        .attr("role", "alert")
                        .children([rename.error]),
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
              ])
          : null,
    },
    h,
  );
};
