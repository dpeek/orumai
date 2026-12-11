import { Temporal } from "@js-temporal/polyfill";
import { MultiCombobox, Popover } from "@orumai/ui";
import { Schema } from "effect";
import { ItemId } from "./items-contract.ts";

const DropdownProperty = Schema.Literals([
  "status",
  "priority",
  "assignee",
  "projectId",
]);
const PopoverProperty = Schema.Literals(["tagIds", "dueOn"]);
export const Property = Schema.Literals([
  ...DropdownProperty.literals,
  ...PopoverProperty.literals,
]);
export type Property = typeof Property.Type;
export const propertyLabels: Record<Property, string> = {
  tagIds: "Tags",
  status: "Status",
  priority: "Priority",
  assignee: "Assignee",
  projectId: "Project",
  dueOn: "Due date",
};

export const PickerTarget = Schema.Struct({
  id: ItemId,
  field: Property,
  surface: Schema.Literals(["detail", "row", "creation"]),
});
export type PickerTarget = typeof PickerTarget.Type;
export const pickerId = ({ id, field, surface }: PickerTarget) =>
  `task-${surface}-${field}-${id}`;

export const DropdownTarget = Schema.Struct({
  ...PickerTarget.fields,
  field: DropdownProperty,
});
export type DropdownTarget = typeof DropdownTarget.Type;

export const PopoverTarget = Schema.Struct({
  ...PickerTarget.fields,
  field: PopoverProperty,
});
export type PopoverTarget = typeof PopoverTarget.Type;

export const Picker = Schema.Struct({
  ...PopoverTarget.fields,
  popover: Popover.Model,
  search: MultiCombobox.Model,
  calendarOpen: Schema.Boolean,
  today: Schema.String,
  calendarFocusing: Schema.Boolean,
});
export type Picker = typeof Picker.Type;

export const initPicker = (target: PopoverTarget): Picker => {
  const id = pickerId(target);
  return {
    ...target,
    popover: Popover.init({ id }),
    search: MultiCombobox.init(`${id}-search`),
    calendarOpen: false,
    calendarFocusing: false,
    today: Temporal.Now.plainDateISO().toString(),
  };
};

export const calendarChoice = "calendar";
export const clearChoice = "clear";
export const dueChoices = (localDate: string) => {
  const today = Temporal.PlainDate.from(localDate);
  return [
    { id: today.toString(), name: "Today" },
    { id: today.add({ days: 1 }).toString(), name: "Tomorrow" },
    { id: today.add({ days: 2 }).toString(), name: "In 2 days" },
    {
      id: today.add({ days: 7 - today.dayOfWeek }).toString(),
      name: "End of week",
    },
    { id: today.add({ days: 7 }).toString(), name: "In 1 week" },
  ].map(({ id, name }, index) => ({ id: `${index}:${id}`, name, date: id }));
};
