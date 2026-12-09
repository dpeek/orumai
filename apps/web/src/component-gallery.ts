import { workspacePath } from "@orumai/core";
import { backIcon, buttonClassName, checkbox } from "@orumai/ui";
import { Schema } from "effect";
import { Submodel } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";

const examples = [
  { id: "unchecked", label: "Starts unchecked", disabled: false },
  { id: "checked", label: "Starts checked", disabled: false },
  { id: "disabled-unchecked", label: "Disabled, unchecked", disabled: true },
  { id: "disabled-checked", label: "Disabled, checked", disabled: true },
  { id: "accent", label: "Green accent", disabled: false },
] as const;
const ExampleId = Schema.Literals(examples.map(({ id }) => id));

const previewThemes = [
  { theme: "light", label: "Light theme" },
  { theme: "dark", label: "Dark theme" },
] as const;

export const Model = Schema.Struct({
  checked: Schema.Record(ExampleId, Schema.Boolean),
});
type Model = typeof Model.Type;

export const initial: Model = {
  checked: {
    unchecked: false,
    checked: true,
    "disabled-unchecked": false,
    "disabled-checked": true,
    accent: true,
  },
};

export const Message = defineMessageUnion({
  ToggledCheckbox: { id: ExampleId, checked: Schema.Boolean },
});
type Message = typeof Message.Type;

export const update = (model: Model, { id, checked }: Message): Model => ({
  ...model,
  checked: { ...model.checked, [id]: checked },
});

const checkboxComparison = (model: Model, h: HtmlBuilder<Message>) =>
  h.section(
    [h.AriaLabelledBy("component-gallery-checkbox")],
    [
      h.h2([h.Id("component-gallery-checkbox")], ["Checkbox"]),
      h.div(
        [h.Class("component-gallery-previews")],
        previewThemes.map(({ theme, label }) =>
          h.section(
            [
              h.Key(theme),
              h.Class("component-gallery-preview"),
              h.DataAttribute("preview-theme", theme),
              h.AriaLabel(label),
            ],
            examples.map(({ id, label, disabled }) =>
              checkbox(
                {
                  id: `gallery-${theme}-${id}`,
                  label,
                  checked: model.checked[id],
                  disabled,
                  ...(id === "accent"
                    ? { accent: { background: "#8ddbb1" } }
                    : {}),
                  onToggle: (checked) =>
                    Message.ToggledCheckbox({ id, checked }),
                },
                h,
              ),
            ),
          ),
        ),
      ),
    ],
  );

export const view = Submodel.defineView<Model, Message>((model, h) =>
  h.main(
    [h.Class("component-gallery")],
    [
      h.div(
        [h.Class("component-gallery-content")],
        [
          h.header(
            [],
            [
              h.a(
                [
                  h.Href(workspacePath),
                  h.Class(buttonClassName({ variant: "ghost", size: "sm" })),
                ],
                [backIcon(h), "Workspace"],
              ),
              h.h1([], ["Components"]),
            ],
          ),
          checkboxComparison(model, h),
        ],
      ),
    ],
  ),
);
