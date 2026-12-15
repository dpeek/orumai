import { workspacePath } from "@orumai/core";
import {
  alert,
  alertDialog,
  backIcon,
  button,
  buttonClassName,
  calendarIconPaths,
  calendarPicker,
  calendarPickerView,
  CalendarPickerView,
  checkbox,
  clockIconPaths,
  Dialog,
  dialogFooter,
  dialogFormClassName,
  DropdownMenu,
  editIconPaths,
  ellipsisIconPaths,
  field,
  commandMenu,
  input,
  linkIconPaths,
  modalDialog,
  navigationDrawer,
  plusIconPaths,
  Popover,
  searchIconPaths,
  taskIconPaths,
  themeBoundaryClassName,
  toastStack,
  ToastStackEntry,
  Tooltip,
  trashIconPaths,
} from "@orumai/ui";
import { Effect, Option, Schema } from "effect";
import { Command, Submodel, type Update } from "foldkit";
import type { Html, HtmlBuilder } from "foldkit/html";
import { defineMessageUnion } from "foldkit/message";
import { calendarPath } from "./calendar-contract.ts";
import { calendarDate, calendarWeekStart } from "./calendar-time.ts";
import { ItemId, Tag } from "./items-contract.ts";
import { clearTagChoice, createTagPrefix, tagChoices } from "./tag-picker.ts";
import { tagCombobox } from "./tag-picker-view.ts";

const examples = [
  { id: "unchecked", label: "Starts unchecked", disabled: false },
  { id: "checked", label: "Starts checked", disabled: false },
  { id: "disabled-unchecked", label: "Disabled, unchecked", disabled: true },
  { id: "disabled-checked", label: "Disabled, checked", disabled: true },
  { id: "accent", label: "Green accent", disabled: false },
] as const;
const ExampleId = Schema.Literals(examples.map(({ id }) => id));

const calendarDisplayOptions = [
  { id: "weekends", label: "Show weekends" },
  { id: "weekNumbers", label: "Show week numbers" },
] as const;
const CalendarDisplayOption = Schema.Literals(
  calendarDisplayOptions.map(({ id }) => id),
);

const previewThemes = [
  { theme: "light", label: "Light theme" },
  { theme: "dark", label: "Dark theme" },
] as const;
const PreviewTheme = Schema.Literals(previewThemes.map(({ theme }) => theme));
type PreviewTheme = typeof PreviewTheme.Type;
const buttonExamples = [
  { label: "Outline", variant: "outline" },
  { label: "Ghost", variant: "ghost" },
  { label: "Quiet", variant: "quiet" },
  { label: "Subtle", variant: "subtle" },
  { label: "Destructive", variant: "destructive" },
] as const;
const iconButtonExamples = [
  {
    label: "Add item",
    iconPaths: plusIconPaths,
    iconPosition: "start",
    variant: "outline",
    size: "sm",
  },
  {
    label: "Open link",
    iconPaths: linkIconPaths,
    iconPosition: "end",
    variant: "outline",
    size: "sm",
  },
  {
    label: "Edit",
    iconPaths: editIconPaths,
    variant: "ghost",
    size: "icon-sm",
  },
] as const;
const alertExamples = [
  { state: "ready", label: "Ready" },
  { state: "pending", label: "Pending" },
  { state: "error", label: "Error" },
] as const;
const AlertExample = Schema.Literals(alertExamples.map(({ state }) => state));
const ToastExample = Schema.Literals(["Success", "Error", "Stack"]);
const calendarExampleToday = "2026-12-09";
const calendarExampleDate = "2026-12-10";
const previewTags = ["Design", "Documentation", "Research", "Review"].map(
  (name, index) => ({
    id: `f0000000-0000-4000-8000-00000000000${index}`,
    name,
  }),
);
const previewCommands = [
  { value: "task", label: "Add task", iconPaths: taskIconPaths },
  { value: "event", label: "New calendar event", iconPaths: calendarIconPaths },
  { value: "rename", label: "Rename document", iconPaths: editIconPaths },
  { value: "link", label: "Copy link", iconPaths: linkIconPaths },
];
export const todayShortcutKey = "T";

export const Model = Schema.Struct({
  savingButton: Schema.Record(PreviewTheme, Schema.Boolean),
  checked: Schema.Record(ExampleId, Schema.Boolean),
  selectedDate: Schema.String,
  calendarView: CalendarPickerView,
  openPopover: Schema.NullOr(PreviewTheme),
  openCommandMenu: Schema.NullOr(PreviewTheme),
  drawers: Schema.Record(PreviewTheme, Dialog.Model),
  calendarDisplay: Schema.Record(CalendarDisplayOption, Schema.Boolean),
  menuShowDetails: Schema.Boolean,
  menuSort: Schema.Literals(["name", "modified"]),
  alert: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      theme: PreviewTheme,
      state: AlertExample,
      triggerState: AlertExample,
      open: Schema.Boolean,
    }),
  ),
  toastPreview: Schema.NullOr(
    Schema.Struct({
      theme: PreviewTheme,
      entries: Schema.Array(ToastStackEntry),
    }),
  ),
  dialogName: Schema.String,
  dialog: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      theme: PreviewTheme,
      name: Schema.String,
      open: Schema.Boolean,
      pending: Schema.Boolean,
      error: Schema.NullOr(Schema.String),
    }),
  ),
  tags: Schema.Struct({
    catalog: Schema.Array(Tag),
    selected: Schema.Array(ItemId),
    open: Schema.NullOr(PreviewTheme),
    query: Schema.String,
  }),
});
type Model = typeof Model.Type;

export const initial: Model = {
  savingButton: { light: false, dark: false },
  checked: {
    unchecked: false,
    checked: true,
    "disabled-unchecked": false,
    "disabled-checked": true,
    accent: true,
  },
  selectedDate: calendarExampleDate,
  calendarView: calendarPickerView(calendarExampleDate),
  openPopover: null,
  openCommandMenu: null,
  drawers: {
    light: Dialog.init({ id: "gallery-drawer-light" }),
    dark: Dialog.init({ id: "gallery-drawer-dark" }),
  },
  calendarDisplay: { weekends: true, weekNumbers: false },
  menuShowDetails: true,
  menuSort: "name",
  alert: null,
  toastPreview: null,
  dialogName: "Example document",
  dialog: null,
  tags: {
    catalog: previewTags,
    selected: [previewTags[0]!.id],
    open: null,
    query: "",
  },
};

export const Message = defineMessageUnion({
  PressedButtonExample: { theme: PreviewTheme, label: Schema.String },
  SubmittedButtonExample: { theme: PreviewTheme },
  FinishedButtonExample: { theme: PreviewTheme },
  ToggledCheckbox: { id: ExampleId, checked: Schema.Boolean },
  PickedDate: { date: Schema.String },
  BrowsedCalendar: { view: CalendarPickerView },
  PickedMenuAction: {
    action: Schema.String,
    checked: Schema.optionalKey(Schema.Boolean),
  },
  ChangedPopoverOpen: { theme: PreviewTheme, open: Schema.Boolean },
  ChangedCommandMenuOpen: { theme: PreviewTheme, open: Schema.Boolean },
  GotDrawerMessage: { theme: PreviewTheme, message: Dialog.Message },
  ChangedComboboxOpen: { theme: PreviewTheme, open: Schema.Boolean },
  QueriedCombobox: { theme: PreviewTheme, query: Schema.String },
  PickedComboboxOption: { theme: PreviewTheme, value: Schema.String },
  OpenedAlertExample: { theme: PreviewTheme, state: AlertExample },
  DismissedAlertExample: {},
  ConfirmedAlertExample: {},
  FinishedAlertExample: { id: Schema.String },
  ShowToastExample: { theme: PreviewTheme, example: ToastExample },
  DismissToastExample: { theme: PreviewTheme, id: Schema.String },
  UndoToastExample: { theme: PreviewTheme, id: Schema.String },
  OpenedDialogExample: { theme: PreviewTheme },
  ChangedDialogName: { name: Schema.String },
  DismissedDialogExample: {},
  SubmittedDialogExample: {},
  SavedDialogExample: { id: Schema.String },
  ToggledCalendarDisplay: {
    id: CalendarDisplayOption,
    checked: Schema.Boolean,
  },
});
type Message = typeof Message.Type;

const previewToast = (
  entry: Omit<ToastStackEntry, "id" | "revision">,
): ToastStackEntry => ({ ...entry, id: crypto.randomUUID(), revision: 0 });

const toastExamples = (example: typeof ToastExample.Type) => {
  switch (example) {
    case "Success":
      return [previewToast({ variant: "Success", title: "Changes saved." })];
    case "Error":
      return [
        previewToast({
          variant: "Error",
          title: "Could not save changes.",
          description: "Try again when you’re back online.",
        }),
      ];
    case "Stack":
      return [
        previewToast({ variant: "Success", title: "Message sent." }),
        previewToast({ variant: "Warning", title: "Draft needs attention." }),
        previewToast({ variant: "Error", title: "Could not sync changes." }),
        previewToast({
          variant: "Success",
          title: "Item deleted.",
          actionLabel: "Undo",
        }),
      ];
  }
};

export const selectToday = () =>
  Message.PickedDate({ date: calendarExampleToday });

const FinishAlertExample = Command.define("FinishGalleryAlertExample", {
  args: { id: Schema.String },
  messages: [Message.FinishedAlertExample],
  execute: ({ id }) =>
    Effect.sleep("3 seconds").pipe(
      Effect.as(Message.FinishedAlertExample({ id })),
    ),
});

const SaveDialogExample = Command.define("SaveGalleryDialogExample", {
  args: { id: Schema.String },
  messages: [Message.SavedDialogExample],
  execute: ({ id }) =>
    Effect.sleep("1 second").pipe(
      Effect.as(Message.SavedDialogExample({ id })),
    ),
});

const SaveButtonExample = Command.define("SaveGalleryButtonExample", {
  args: { theme: PreviewTheme },
  messages: [Message.FinishedButtonExample],
  execute: ({ theme }) =>
    Effect.sleep("2 seconds").pipe(
      Effect.as(Message.FinishedButtonExample({ theme })),
    ),
});

const transition = (model: Model, message: Message): Model =>
  Message.match(message, {
    PressedButtonExample: ({ theme, label }) => ({
      ...model,
      toastPreview: {
        theme,
        entries: [
          previewToast({ variant: "Info", title: `${label} pressed.` }),
        ],
      },
    }),
    SubmittedButtonExample: ({ theme }) =>
      model.savingButton[theme]
        ? model
        : { ...model, savingButton: { ...model.savingButton, [theme]: true } },
    FinishedButtonExample: ({ theme }) => ({
      ...model,
      savingButton: { ...model.savingButton, [theme]: false },
      toastPreview: { theme, entries: toastExamples("Success") },
    }),
    PickedDate: ({ date }) => ({
      ...model,
      selectedDate: date,
      calendarView: calendarPickerView(date),
    }),
    BrowsedCalendar: ({ view }) => ({
      ...model,
      calendarView: view,
    }),
    ToggledCheckbox: ({ id, checked }) => ({
      ...model,
      checked: { ...model.checked, [id]: checked },
    }),
    ChangedPopoverOpen: ({ theme, open }) => ({
      ...model,
      openPopover: open
        ? theme
        : model.openPopover === theme
          ? null
          : model.openPopover,
    }),
    ChangedCommandMenuOpen: ({ theme, open }) =>
      open || model.openCommandMenu === theme
        ? { ...model, openCommandMenu: open ? theme : null }
        : model,
    ChangedComboboxOpen: ({ theme, open }) =>
      open || model.tags.open === theme
        ? {
            ...model,
            tags: { ...model.tags, open: open ? theme : null, query: "" },
          }
        : model,
    QueriedCombobox: ({ theme, query }) =>
      model.tags.open === theme
        ? { ...model, tags: { ...model.tags, query } }
        : model,
    PickedComboboxOption: ({ theme, value }) => {
      const tags = model.tags;
      if (tags.open !== theme) return model;
      if (value === clearTagChoice)
        return { ...model, tags: { ...tags, selected: [] } };
      const { choices } = tagChoices(tags.query, tags.selected, tags.catalog);
      if (!choices.some(({ id, disabled }) => id === value && !disabled))
        return model;
      if (value.startsWith(createTagPrefix)) {
        const tag = {
          id: crypto.randomUUID(),
          name: value.slice(createTagPrefix.length),
        };
        return {
          ...model,
          tags: {
            ...tags,
            catalog: [...tags.catalog, tag],
            selected: [...tags.selected, tag.id],
          },
        };
      }
      const selected = tags.selected.includes(value)
        ? tags.selected.filter((id) => id !== value)
        : [...tags.selected, value];
      return { ...model, tags: { ...tags, selected } };
    },
    PickedMenuAction: ({ action, checked }): Model => {
      if (action === "details")
        return { ...model, menuShowDetails: checked ?? false };
      if (action === "name" || action === "modified")
        return { ...model, menuSort: action };
      return model;
    },
    OpenedAlertExample: ({ theme, state }) => ({
      ...model,
      alert: {
        id: crypto.randomUUID(),
        theme,
        state,
        triggerState: state,
        open: true,
      },
    }),
    DismissedAlertExample: () =>
      model.alert?.open && model.alert.state !== "pending"
        ? { ...model, alert: { ...model.alert, open: false } }
        : model,
    ConfirmedAlertExample: (): Model =>
      model.alert?.open && model.alert.state !== "pending"
        ? { ...model, alert: { ...model.alert, state: "pending" } }
        : model,
    FinishedAlertExample: ({ id }) =>
      model.alert?.id === id &&
      model.alert.open &&
      model.alert.state === "pending"
        ? { ...model, alert: { ...model.alert, open: false } }
        : model,
    ShowToastExample: ({ theme, example }) => ({
      ...model,
      toastPreview: { theme, entries: toastExamples(example) },
    }),
    DismissToastExample: ({ theme, id }) => {
      const preview = model.toastPreview;
      return preview?.theme === theme
        ? {
            ...model,
            toastPreview: {
              theme,
              entries: preview.entries.filter((entry) => entry.id !== id),
            },
          }
        : model;
    },
    UndoToastExample: ({ theme, id }) => {
      const preview = model.toastPreview;
      if (
        preview?.theme !== theme ||
        !preview.entries.some((entry) => entry.id === id && entry.actionLabel)
      )
        return model;
      return {
        ...model,
        toastPreview: {
          theme,
          entries: [
            ...preview.entries.filter((entry) => entry.id !== id),
            previewToast({ variant: "Success", title: "Item restored." }),
          ],
        },
      };
    },
    OpenedDialogExample: ({ theme }) => ({
      ...model,
      dialog: {
        id: crypto.randomUUID(),
        theme,
        name: model.dialogName,
        open: true,
        pending: false,
        error: null,
      },
    }),
    ChangedDialogName: ({ name }) =>
      model.dialog?.open && !model.dialog.pending
        ? { ...model, dialog: { ...model.dialog, name, error: null } }
        : model,
    DismissedDialogExample: () =>
      model.dialog?.open && !model.dialog.pending
        ? { ...model, dialog: { ...model.dialog, open: false } }
        : model,
    SubmittedDialogExample: () => {
      if (!model.dialog?.open || model.dialog.pending) return model;
      const name = model.dialog.name.trim();
      return {
        ...model,
        dialog: name
          ? { ...model.dialog, name, pending: true }
          : { ...model.dialog, error: "Enter a document name." },
      };
    },
    SavedDialogExample: ({ id }) =>
      model.dialog?.id === id && model.dialog.pending
        ? {
            ...model,
            dialogName: model.dialog.name,
            dialog: { ...model.dialog, open: false, pending: false },
          }
        : model,
    GotDrawerMessage: ({ theme, message }) => ({
      ...model,
      drawers: {
        ...model.drawers,
        [theme]: Dialog.update(model.drawers[theme], message).model,
      },
    }),
    ToggledCalendarDisplay: ({ id, checked }) => ({
      ...model,
      calendarDisplay: { ...model.calendarDisplay, [id]: checked },
    }),
  });

export const update = (
  model: Model,
  message: Message,
): Update.Return<Model, Message> => {
  const next = transition(model, message);
  if (message._tag === "SubmittedButtonExample" && next !== model)
    return {
      model: next,
      commands: [SaveButtonExample({ theme: message.theme })],
    };
  if (next.dialog?.pending && !model.dialog?.pending)
    return {
      model: next,
      commands: [SaveDialogExample({ id: next.dialog.id })],
    };
  return next.alert?.open &&
    next.alert.state === "pending" &&
    next.alert !== model.alert
    ? { model: next, commands: [FinishAlertExample({ id: next.alert.id })] }
    : { model: next };
};

const previews = (
  h: HtmlBuilder<Message>,
  content: (theme: PreviewTheme) => Html[],
) =>
  h.div(
    [h.Class("component-gallery-previews")],
    previewThemes.map(({ theme, label }) =>
      h.section(
        [
          h.Key(theme),
          h.Class(`component-gallery-preview ${themeBoundaryClassName}`),
          h.DataAttribute("theme", theme),
          h.AriaLabel(label),
        ],
        content(theme),
      ),
    ),
  );

const buttonPreview = (model: Model, h: HtmlBuilder<Message>) =>
  h.section(
    [h.AriaLabelledBy("component-gallery-button")],
    [
      h.h2([h.Id("component-gallery-button")], ["Button"]),
      previews(h, (theme) => [
        h.form(
          [
            h.Class("component-gallery-dialog-actions"),
            h.OnSubmit(Message.SubmittedButtonExample({ theme })),
          ],
          [
            button(
              {
                type: "submit",
                size: "sm",
                children: [model.savingButton[theme] ? "Saving…" : "Save"],
                loading: model.savingButton[theme],
              },
              h,
            ),
            ...buttonExamples.map(({ label, variant }) =>
              button(
                {
                  variant,
                  children: [label],
                  size: "sm",
                  onClick: Message.PressedButtonExample({
                    theme,
                    label,
                  }),
                },
                h,
              ),
            ),
            button({ children: ["Disabled"], size: "sm", disabled: true }, h),
          ],
        ),
        h.div(
          [h.Class("component-gallery-dialog-actions")],
          [
            button({ children: ["Loading…"], size: "sm", loading: true }, h),
            ...iconButtonExamples.map(({ label, ...example }) =>
              button(
                {
                  ...example,
                  children: label === "Edit" ? [] : [label],
                  ...(label === "Edit" ? { ariaLabel: label } : {}),
                  onClick: Message.PressedButtonExample({
                    theme,
                    label,
                  }),
                },
                h,
              ),
            ),
          ],
        ),
      ]),
    ],
  );

const checkboxPreview = (model: Model, h: HtmlBuilder<Message>) =>
  h.section(
    [h.AriaLabelledBy("component-gallery-checkbox")],
    [
      h.h2([h.Id("component-gallery-checkbox")], ["Checkbox"]),
      previews(h, (theme) =>
        examples.map(({ id, label, disabled }) =>
          checkbox(
            {
              id: `gallery-${theme}-${id}`,
              label,
              checked: model.checked[id],
              disabled,
              ...(id === "accent" ? { accent: { background: "#8ddbb1" } } : {}),
              onToggle: (checked) => Message.ToggledCheckbox({ id, checked }),
            },
            h,
          ),
        ),
      ),
    ],
  );

const calendarPreview = (model: Model, h: HtmlBuilder<Message>) => {
  const visibleWeekStart = calendarWeekStart(calendarDate(model.selectedDate));

  return h.section(
    [h.AriaLabelledBy("component-gallery-calendar")],
    [
      h.h2([h.Id("component-gallery-calendar")], ["Calendar picker"]),
      previews(h, (theme) => [
        h.div(
          [h.Class("component-gallery-calendar")],
          [
            calendarPicker(
              {
                id: `gallery-calendar-${theme}`,
                selectedDate: model.selectedDate,
                today: calendarExampleToday,
                visibleWeekStart,
                navigation: {
                  view: model.calendarView,
                  onBrowse: (view) => Message.BrowsedCalendar({ view }),
                },
                onPick: (date) => Message.PickedDate({ date }),
              },
              h,
            ),
          ],
        ),
      ]),
    ],
  );
};

const tooltipPreview = (h: HtmlBuilder<Message>) =>
  h.section(
    [h.AriaLabelledBy("component-gallery-tooltip")],
    [
      h.h2([h.Id("component-gallery-tooltip")], ["Tooltip"]),
      previews(h, () => [
        Tooltip.iconTooltipGroup(
          {
            items: [
              {
                id: "calendar",
                label: "Calendar",
                iconPaths: calendarIconPaths,
                side: "top",
                trigger: { _tag: "Link", href: calendarPath },
              },
              {
                id: "today",
                label: "Select today",
                iconPaths: clockIconPaths,
                side: "top",
                shortcut: {
                  keys: `Shift+${todayShortcutKey}`,
                  keycaps: ["⇧", todayShortcutKey],
                },
                trigger: { _tag: "Button", activates: true },
              },
            ],
            onActivate: selectToday,
          },
          h,
        ),
      ]),
    ],
  );

const popoverPreview = (model: Model, h: HtmlBuilder<Message>) =>
  h.section(
    [h.AriaLabelledBy("component-gallery-popover")],
    [
      h.h2([h.Id("component-gallery-popover")], ["Popover"]),
      previews(h, (theme) => [
        Popover.view(
          {
            model: {
              id: `gallery-popover-${theme}`,
              isOpen: model.openPopover === theme,
              hasOpened: true,
            },
            label: "Calendar display",
            trigger: h.span([], ["Calendar display"]),
            triggerButton: { variant: "ghost", size: "sm" },
            placement: "bottom-start",
            content: h.div(
              [h.Class("component-gallery-popover-options")],
              calendarDisplayOptions.map(({ id, label }) =>
                checkbox(
                  {
                    id: `gallery-popover-${theme}-${id}`,
                    label,
                    checked: model.calendarDisplay[id],
                    onToggle: (checked) =>
                      Message.ToggledCalendarDisplay({ id, checked }),
                  },
                  h,
                ),
              ),
            ),
            toParentMessage: (message) =>
              Message.ChangedPopoverOpen({
                theme,
                open: message._tag === "RequestedOpen",
              }),
          },
          h,
        ),
      ]),
    ],
  );

const dropdownMenuPreview = (model: Model, h: HtmlBuilder<Message>) => {
  const pick = (action: string, checked?: boolean) =>
    Message.PickedMenuAction({
      action,
      ...(checked === undefined ? {} : { checked }),
    });
  return h.section(
    [h.AriaLabelledBy("component-gallery-menu")],
    [
      h.h2([h.Id("component-gallery-menu")], ["Dropdown menu"]),
      previews(h, (theme) => [
        h.div(
          [
            h.OnKeyDownPreventDefault(
              (key, { altKey, ctrlKey, metaKey, shiftKey }) =>
                key === "Enter" && altKey && !ctrlKey && !metaKey && !shiftKey
                  ? Option.some(pick("edit"))
                  : Option.none(),
            ),
          ],
          [
            DropdownMenu.actionMenu(
              {
                id: `gallery-menu-${theme}`,
                label: "Document actions",
                triggers: [
                  { label: "Actions", iconPaths: ellipsisIconPaths },
                  {
                    label: "Hover",
                    text: "Hover",
                    openOnHover: true,
                    delay: 200,
                  },
                ],
                contextLabel: "Context",
                onPick: pick,
                groups: [
                  { id: "display", label: "Display" },
                  { id: "sort", label: "Sort by", radio: true },
                ],
                items: [
                  {
                    action: "edit",
                    label: "Edit",
                    iconPaths: editIconPaths,
                    shortcut: { keys: "Alt+Enter", keycaps: ["⌥", "↵"] },
                  },
                  {
                    action: "open",
                    label: "Open Calendar",
                    iconPaths: calendarIconPaths,
                    href: calendarPath,
                  },
                  {
                    action: "share",
                    label: "Share",
                    iconPaths: linkIconPaths,
                    disabled: true,
                  },
                  {
                    action: "move",
                    label: "Move to",
                    submenu: {
                      items: [
                        { action: "personal", label: "Personal" },
                        { action: "team", label: "Team" },
                      ],
                    },
                  },
                  {
                    action: "find",
                    label: "Find",
                    iconPaths: searchIconPaths,
                    submenu: {
                      searchLabel: "Search actions",
                      options: { autoHighlight: true },
                      items: [
                        {
                          action: "duplicate",
                          label: "Duplicate",
                          iconPaths: ["M9 9h10v10H9zM15 9V5H5v10h4"],
                        },
                        {
                          action: "rename",
                          label: "Rename",
                          iconPaths: editIconPaths,
                        },
                        {
                          action: "archive",
                          label: "Archive",
                          iconPaths: ["M4 8h16v11H4zM3 4h18v4H3zM10 12h4"],
                        },
                      ],
                    },
                  },
                  {
                    action: "details",
                    label: "Show details",
                    group: "display",
                    selection: "checkbox",
                    checked: model.menuShowDetails,
                  },
                  {
                    action: "name",
                    label: "Name",
                    group: "sort",
                    selection: "radio",
                    checked: model.menuSort === "name",
                  },
                  {
                    action: "modified",
                    label: "Last modified",
                    group: "sort",
                    selection: "radio",
                    checked: model.menuSort === "modified",
                  },
                  {
                    action: "delete",
                    label: "Delete",
                    iconPaths: trashIconPaths,
                    destructive: true,
                  },
                ],
              },
              h,
            ),
          ],
        ),
      ]),
    ],
  );
};

const comboboxPreview = ({ tags }: Model, h: HtmlBuilder<Message>) =>
  h.section(
    [h.AriaLabelledBy("component-gallery-combobox")],
    [
      h.h2([h.Id("component-gallery-combobox")], ["Combobox"]),
      previews(h, (theme) => [
        tagCombobox(
          {
            id: `gallery-combobox-${theme}`,
            open: tags.open === theme,
            query: tags.open === theme ? tags.query : "",
            tags: tags.catalog,
            tagIds: tags.selected,
            onOpenChange: (open) =>
              Message.ChangedComboboxOpen({ theme, open }),
            onQuery: (query) => Message.QueriedCombobox({ theme, query }),
            onPick: (value) => Message.PickedComboboxOption({ theme, value }),
          },
          h,
        ),
      ]),
    ],
  );

const commandMenuPreview = (
  { openCommandMenu }: Model,
  h: HtmlBuilder<Message>,
) =>
  h.section(
    [h.AriaLabelledBy("component-gallery-command-menu")],
    [
      h.h2([h.Id("component-gallery-command-menu")], ["Command menu"]),
      previews(h, (theme) => {
        const id = `gallery-command-${theme}`;
        const triggerId = `${id}-button`;
        const open = openCommandMenu === theme;
        const dismiss = () =>
          Message.ChangedCommandMenuOpen({ theme, open: false });
        return [
          button(
            {
              variant: "ghost",
              size: "sm",
              dialogId: id,
              attributes: [h.Id(triggerId), h.AriaExpanded(open)],
              onClick: Message.ChangedCommandMenuOpen({ theme, open: true }),
              children: ["Open commands"],
            },
            h,
          ),
          modalDialog(
            {
              id,
              triggerId,
              title: "Command menu",
              showHeader: false,
              padded: false,
              open,
              pending: false,
              onDismiss: dismiss,
              content: open
                ? commandMenu(
                    {
                      id: `${id}-search`,
                      items: previewCommands,
                      onPick: dismiss,
                    },
                    h,
                  )
                : h.empty,
            },
            h,
          ),
        ];
      }),
    ],
  );

const alertDialogPreview = ({ alert }: Model, h: HtmlBuilder<Message>) =>
  h.section(
    [h.AriaLabelledBy("component-gallery-alert-dialog")],
    [
      h.h2([h.Id("component-gallery-alert-dialog")], ["Alert dialog"]),
      previews(h, (theme) => {
        const id = `gallery-alert-dialog-${theme}`;
        const example = alert?.theme === theme ? alert : null;
        return [
          h.div(
            [h.Class("component-gallery-dialog-actions")],
            alertExamples.map(({ state, label }) =>
              h.button(
                [
                  h.Id(`${id}-${state}-button`),
                  h.Type("button"),
                  h.AriaHasPopup("dialog"),
                  h.AriaControls(id),
                  h.AriaExpanded(
                    example?.open === true && example.triggerState === state,
                  ),
                  h.Class(buttonClassName({ variant: "ghost", size: "sm" })),
                  h.OnClick(Message.OpenedAlertExample({ theme, state })),
                ],
                [label],
              ),
            ),
          ),
          alertDialog(
            {
              id,
              triggerId: `${id}-${example?.triggerState ?? "ready"}-button`,
              open: example?.open ?? false,
              title: "Delete file?",
              description: "“Example document” will be permanently deleted.",
              confirmLabel: "Delete file",
              pendingLabel: "Deleting…",
              pending: example?.state === "pending",
              disabled: false,
              error:
                example?.state === "error"
                  ? "Could not delete the file. Try again."
                  : null,
              onConfirm: Message.ConfirmedAlertExample,
              onDismiss: Message.DismissedAlertExample,
            },
            h,
          ),
        ];
      }),
    ],
  );

const dialogPreview = ({ dialog }: Model, h: HtmlBuilder<Message>) =>
  h.section(
    [h.AriaLabelledBy("component-gallery-dialog")],
    [
      h.h2([h.Id("component-gallery-dialog")], ["Dialog"]),
      previews(h, (theme) => {
        const id = `gallery-dialog-${theme}`;
        const triggerId = `${id}-button`;
        const errorId = `${id}-error`;
        const example = dialog?.theme === theme ? dialog : null;
        const open = example?.open ?? false;
        const pending = example?.pending ?? false;
        const error = example?.error ?? null;
        return [
          button(
            {
              variant: "ghost",
              size: "sm",
              dialogId: id,
              attributes: [h.Id(triggerId), h.AriaExpanded(open)],
              onClick: Message.OpenedDialogExample({ theme }),
              children: ["Edit document name"],
            },
            h,
          ),
          modalDialog(
            {
              id,
              triggerId,
              open,
              pending,
              title: "Edit document name",
              onDismiss: Message.DismissedDialogExample,
              content: h.form(
                [
                  h.Class(dialogFormClassName),
                  h.OnSubmit(Message.SubmittedDialogExample()),
                ],
                [
                  field(
                    "Document name",
                    input(
                      [
                        h.Autofocus(true),
                        h.Value(example?.name ?? ""),
                        h.Readonly(pending),
                        h.AriaInvalid(error !== null),
                        ...(error ? [h.AriaDescribedBy(errorId)] : []),
                        h.OnInput((name) =>
                          Message.ChangedDialogName({ name }),
                        ),
                      ],
                      h,
                    ),
                    h,
                  ),
                  alert(
                    {
                      message: error,
                      messageId: errorId,
                      severity: "error",
                      announcement: "alert",
                    },
                    h,
                  ),
                  dialogFooter(
                    [
                      button(
                        {
                          variant: "outline",
                          disabled: pending,
                          onClick: Message.DismissedDialogExample(),
                          children: ["Cancel"],
                        },
                        h,
                      ),
                      button(
                        {
                          type: "submit",
                          disabled: pending,
                          focusableWhenDisabled: true,
                          attributes: [h.AriaBusy(pending)],
                          children: [pending ? "Saving…" : "Save name"],
                        },
                        h,
                      ),
                    ],
                    h,
                  ),
                ],
              ),
            },
            h,
          ),
        ];
      }),
    ],
  );

const drawerPreview = (model: Model, h: HtmlBuilder<Message>) =>
  h.section(
    [h.AriaLabelledBy("component-gallery-drawer")],
    [
      h.h2([h.Id("component-gallery-drawer")], ["Drawer"]),
      previews(h, (theme) => {
        const drawer = model.drawers[theme];
        const { id, isOpen } = drawer;
        const triggerId = `${id}-button`;
        const toDrawerMessage = (message: typeof Dialog.Message.Type) =>
          Message.GotDrawerMessage({ theme, message });
        return [
          button(
            {
              variant: "ghost",
              size: "sm",
              dialogId: id,
              attributes: [h.Id(triggerId), h.AriaExpanded(isOpen)],
              onClick: toDrawerMessage(Dialog.Message.RequestedOpen()),
              children: ["Calendar display"],
            },
            h,
          ),
          navigationDrawer(
            {
              model: drawer,
              triggerId,
              title: "Calendar display",
              toParentMessage: toDrawerMessage,
              content: h.div(
                [h.Class("component-gallery-popover-options")],
                calendarDisplayOptions.map(({ id: option, label }) =>
                  checkbox(
                    {
                      id: `${id}-${option}`,
                      label,
                      checked: model.calendarDisplay[option],
                      onToggle: (checked) =>
                        Message.ToggledCalendarDisplay({ id: option, checked }),
                    },
                    h,
                  ),
                ),
              ),
            },
            h,
          ),
        ];
      }),
    ],
  );

const toastPreview = ({ toastPreview }: Model, h: HtmlBuilder<Message>) =>
  h.section(
    [h.AriaLabelledBy("component-gallery-toast")],
    [
      h.h2([h.Id("component-gallery-toast")], ["Toast"]),
      previews(h, (theme) => [
        h.div(
          [h.Class("component-gallery-dialog-actions")],
          ToastExample.literals.map((example) =>
            button(
              {
                variant: "ghost",
                size: "sm",
                onClick: Message.ShowToastExample({ theme, example }),
                children: [example],
              },
              h,
            ),
          ),
        ),
        toastPreview?.theme === theme
          ? toastStack(
              {
                id: `gallery-toast-${theme}`,
                entries: toastPreview.entries,
                onDismiss: (id) => Message.DismissToastExample({ theme, id }),
                onAction: (id) => Message.UndoToastExample({ theme, id }),
              },
              h,
            )
          : h.empty,
      ]),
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
          buttonPreview(model, h),
          checkboxPreview(model, h),
          calendarPreview(model, h),
          tooltipPreview(h),
          popoverPreview(model, h),
          dropdownMenuPreview(model, h),
          comboboxPreview(model, h),
          commandMenuPreview(model, h),
          dialogPreview(model, h),
          alertDialogPreview(model, h),
          drawerPreview(model, h),
          toastPreview(model, h),
        ],
      ),
    ],
  ),
);
