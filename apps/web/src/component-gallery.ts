import { workspacePath } from "@orumai/core";
import {
  buttonClassName,
  calendarIconPaths,
  calendarPickerView,
  CalendarPickerView,
  clockIconPaths,
  dialogFormClassName,
  editIconPaths,
  ellipsisIconPaths,
  fieldClassNames,
  inputClassName,
  linkIconPaths,
  plusIconPaths,
  searchIconPaths,
  taskIconPaths,
  themeBoundaryClassName,
  ToastStackEntry,
  trashIconPaths,
} from "@orumai/ui";
import {
  alert,
  AlertDialog,
  buttonIconClassNames,
  CalendarPicker,
  Checkbox,
  Combobox,
  CommandMenu,
  dialogFooterClassName,
  DropdownMenu,
  ModalDialog,
  NavigationDrawer,
  PopoverPanel,
  popoverClassNames,
  spinnerIconPath,
  spinnerRotationClassName,
  ToastStack,
  TooltipGroup,
} from "@orumai/ui/effect";
import { defaultToastLimit } from "@orumai/ui/toast-entry";
import { Effect, Schema, Stream } from "effect";
import { Command, Mount, UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button } from "effect/ui/kit";
import { calendarPath } from "./calendar-contract.ts";
import { calendarDate, calendarWeekStart } from "./calendar-time.ts";
import { ItemId, Tag } from "./items-contract.ts";
import { isShortcut } from "./keyboard-shortcut.ts";
import { clearTagChoice, createTagPrefix, tagChoices } from "./tag-picker.ts";
import { tagComboboxConfig } from "./tag-picker-view.ts";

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
const todayShortcutKey = "T";

const Model = Schema.Struct({
  savingButton: Schema.Record(PreviewTheme, Schema.Boolean),
  checked: Schema.Record(ExampleId, Schema.Boolean),
  selectedDate: Schema.String,
  calendarView: CalendarPickerView,
  openPopover: Schema.NullOr(PreviewTheme),
  openCommandMenu: Schema.NullOr(PreviewTheme),
  drawerOpen: Schema.Record(PreviewTheme, Schema.Boolean),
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

const initial: Model = {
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
  drawerOpen: { light: false, dark: false },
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

const Message = UiSchema.TaggedEnum({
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
  ChangedDrawerOpen: { theme: PreviewTheme, open: Schema.Boolean },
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

const selectToday = () => Message.PickedDate({ date: calendarExampleToday });

const FinishAlertExample = Command.make(
  "FinishGalleryAlertExample",
  { args: { id: Schema.String } },
  ({ id }) =>
    Effect.sleep("3 seconds").pipe(
      Effect.as(Message.FinishedAlertExample({ id })),
    ),
);

const SaveDialogExample = Command.make(
  "SaveGalleryDialogExample",
  { args: { id: Schema.String } },
  ({ id }) =>
    Effect.sleep("1 second").pipe(
      Effect.as(Message.SavedDialogExample({ id })),
    ),
);

const SaveButtonExample = Command.make(
  "SaveGalleryButtonExample",
  { args: { theme: PreviewTheme } },
  ({ theme }) =>
    Effect.sleep("2 seconds").pipe(
      Effect.as(Message.FinishedButtonExample({ theme })),
    ),
);

const WatchTodayShortcut = Mount.makeStream(
  "WatchGalleryTodayShortcut",
  {},
  (root: HTMLElement) =>
    Stream.fromEventListener<KeyboardEvent>(root.ownerDocument, "keydown").pipe(
      Stream.filter((event) => isShortcut(event, todayShortcutKey, true)),
      Stream.map(selectToday),
    ),
);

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
    ChangedDrawerOpen: ({ theme, open }) => ({
      ...model,
      drawerOpen: { ...model.drawerOpen, [theme]: open },
    }),
    ToggledCalendarDisplay: ({ id, checked }) => ({
      ...model,
      calendarDisplay: { ...model.calendarDisplay, [id]: checked },
    }),
  });

type GalleryHtml = Html.H<Message>;
type Content = View.Input<Message>;

const icon = (h: GalleryHtml, paths: readonly string[], spinning = false) =>
  h.svg
    .class(buttonIconClassNames.graphic, spinning && spinnerRotationClassName)
    .attrs({
      "aria-hidden": "true",
      width: "16",
      height: "16",
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
    })
    .children(...paths.map((path) => h.path.attr("d", path)));

type ButtonExample = Parameters<typeof buttonClassName>[0] & {
  label: string;
  iconOnly?: boolean;
  iconPaths?: readonly string[];
  iconPosition?: "start" | "end";
  onPress?: Message;
  type?: "submit" | "button";
  disabled?: boolean;
  loading?: boolean;
  id?: string;
  dialogId?: string;
  expanded?: boolean;
};
const button = (h: GalleryHtml, props: ButtonExample) => {
  const { label, iconOnly, loading } = props;
  const paths = loading ? [spinnerIconPath] : props.iconPaths;
  const graphic = paths && icon(h, paths, loading);
  const content =
    graphic && !iconOnly
      ? h.span
          .class(buttonIconClassNames.content)
          .children(
            props.iconPosition !== "end" && graphic,
            label,
            props.iconPosition === "end" && graphic,
          )
      : (graphic ?? label);
  return Button(h, {
    props: {
      type: props.type,
      disabled: props.disabled || loading,
      focusableWhenDisabled: loading,
    },
    onPress: props.onPress,
  })
    .class(buttonClassName(props))
    .attrs({
      id: props.id,
      "data-slot": "button",
      "aria-label": iconOnly ? label : undefined,
      "aria-busy": loading ? "true" : undefined,
      "aria-haspopup": props.dialogId ? "dialog" : undefined,
      "aria-controls": props.dialogId,
      "aria-expanded":
        props.expanded === undefined
          ? undefined
          : props.expanded
            ? "true"
            : "false",
    })
    .children(content);
};

const preview = (
  h: GalleryHtml,
  name: string,
  title: string,
  content: (theme: PreviewTheme) => readonly Content[],
) => {
  const id = `component-gallery-${name}`;
  return h.section.attr("aria-labelledby", id).children(
    h.h2.id(id).children(title),
    h.div.class("component-gallery-previews").children(
      ...previewThemes.map(({ theme, label }) =>
        h.section
          .key(theme)
          .class("component-gallery-preview", themeBoundaryClassName)
          .attrs({ "data-theme": theme, "aria-label": label })
          .children(...content(theme)),
      ),
    ),
  );
};

const buttonPreview = (model: Model, h: GalleryHtml) =>
  preview(h, "button", "Button", (theme) => [
    h.form
      .class("component-gallery-dialog-actions")
      .on("submit", Message.SubmittedButtonExample({ theme }), {
        preventDefault: "always",
      })
      .children(
        button(h, {
          type: "submit",
          size: "sm",
          label: model.savingButton[theme] ? "Saving…" : "Save",
          loading: model.savingButton[theme],
        }),
        ...buttonExamples.map(({ label, variant }) =>
          button(h, {
            variant,
            label,
            size: "sm",
            onPress: Message.PressedButtonExample({ theme, label }),
          }),
        ),
        button(h, { label: "Disabled", size: "sm", disabled: true }),
      ),
    h.div.class("component-gallery-dialog-actions").children(
      button(h, { label: "Loading…", size: "sm", loading: true }),
      ...iconButtonExamples.map((example) =>
        button(h, {
          ...example,
          iconOnly: example.label === "Edit",
          onPress: Message.PressedButtonExample({
            theme,
            label: example.label,
          }),
        }),
      ),
    ),
  ]);

const checkboxPreview = (model: Model, h: GalleryHtml) =>
  preview(h, "checkbox", "Checkbox", (theme) =>
    examples.map(({ id, label, disabled }) =>
      Checkbox(h, {
        key: `gallery-${theme}-${id}`,
        props: {
          controlId: `gallery-${theme}-${id}`,
          label,
          checked: model.checked[id],
          disabled,
          accent: id === "accent" ? { background: "#8ddbb1" } : null,
        },
        onEmit: {
          Toggled: ({ checked }) => Message.ToggledCheckbox({ id, checked }),
        },
      }),
    ),
  );

const calendarPreview = (model: Model, h: GalleryHtml) => {
  const visibleWeekStart = calendarWeekStart(calendarDate(model.selectedDate));
  return preview(h, "calendar", "Calendar picker", (theme) => [
    h.div.class("component-gallery-calendar").children(
      CalendarPicker(h, {
        key: theme,
        props: {
          pickerId: `gallery-calendar-${theme}`,
          selectedDate: model.selectedDate,
          today: calendarExampleToday,
          visibleWeekStart,
          selectionRevision: 0,
          disabled: false,
          sharedView: model.calendarView,
          focusOnMount: false,
        },
        onEmit: {
          Picked: ({ date }) => Message.PickedDate({ date }),
          Browsed: ({ view }) => Message.BrowsedCalendar({ view }),
          Focused: () => undefined,
        },
      }),
    ),
  ]);
};

const tooltipPreview = (h: GalleryHtml) =>
  preview(h, "tooltip", "Tooltip", (theme) => [
    TooltipGroup(h, {
      key: theme,
      props: {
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
      },
      onEmit: { Activated: selectToday },
    }),
  ]);

const calendarOptions = (h: GalleryHtml, model: Model, id: string) =>
  h.div.class("component-gallery-popover-options").children(
    ...calendarDisplayOptions.map(({ id: option, label }) =>
      Checkbox(h, {
        key: `${id}-${option}`,
        props: {
          controlId: `${id}-${option}`,
          label,
          checked: model.calendarDisplay[option],
          disabled: false,
          accent: null,
        },
        onEmit: {
          Toggled: ({ checked }) =>
            Message.ToggledCalendarDisplay({ id: option, checked }),
        },
      }),
    ),
  );

const popoverPreview = (model: Model, h: GalleryHtml) =>
  preview(h, "popover", "Popover", (theme) => {
    const id = `gallery-popover-${theme}`;
    const anchorId = `${id}-button`;
    const panelId = `${id}-panel`;
    const open = model.openPopover === theme;
    return [
      h.div.class(popoverClassNames.root).children(
        button(h, {
          id: anchorId,
          label: "Calendar display",
          variant: "ghost",
          size: "sm",
          dialogId: panelId,
          expanded: open,
          onPress: Message.ChangedPopoverOpen({ theme, open: !open }),
        })
          .class(popoverClassNames.trigger)
          .attr("data-popup-open", open ? "" : undefined),
        PopoverPanel(h, {
          key: id,
          props: {
            panelId,
            contentId: "",
            anchorId,
            label: "Calendar display",
            labelledBy: "",
            open,
            placement: "bottom-start",
            topLayer: true,
            backdrop: true,
            panelClassName: "",
            compact: false,
            focusSelector: "",
            focusPanel: false,
            sideOffset: 4,
          },
          slots: { content: calendarOptions(h, model, id) },
          onEmit: {
            CloseRequested: () =>
              Message.ChangedPopoverOpen({ theme, open: false }),
          },
        }),
      ),
    ];
  });

const dropdownMenuPreview = (model: Model, h: GalleryHtml) => {
  const pick = (action: string, checked?: boolean) =>
    Message.PickedMenuAction({
      action,
      ...(checked === undefined ? {} : { checked }),
    });
  return preview(h, "menu", "Dropdown menu", (theme) => [
    h.div
      .on(
        "keydown",
        ({ key, alt, ctrl, meta, shift }) =>
          key === "Enter" && alt && !ctrl && !meta && !shift
            ? pick("edit")
            : undefined,
        { preventDefault: true },
      )
      .children(
        DropdownMenu(h, {
          key: theme,
          props: {
            menuId: `gallery-menu-${theme}`,
            label: "Document actions",
            triggers: [
              { label: "Actions", iconPaths: ellipsisIconPaths },
              { label: "Hover", text: "Hover", openOnHover: true, delay: 200 },
            ],
            contextLabel: "Context",
            rowLinkId: null,
            hideRowTrigger: false,
            open: null,
            triggerSize: "icon-sm",
            content: {
              options: { align: "start" },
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
          },
          onEmit: {
            Picked: ({ action, checked }) => pick(action, checked),
            Opened: () => undefined,
            Submenu: () => undefined,
            Closed: () => undefined,
          },
        }),
      ),
  ]);
};

const comboboxPreview = ({ tags }: Model, h: GalleryHtml) =>
  preview(h, "combobox", "Combobox", (theme) => [
    Combobox(h, {
      key: theme,
      props: {
        config: tagComboboxConfig({
          id: `gallery-combobox-${theme}`,
          open: tags.open === theme,
          query: tags.open === theme ? tags.query : "",
          tags: tags.catalog,
          tagIds: tags.selected,
        }),
      },
      onEmit: {
        Opened: () => Message.ChangedComboboxOpen({ theme, open: true }),
        Closed: () => Message.ChangedComboboxOpen({ theme, open: false }),
        Queried: ({ query }) => Message.QueriedCombobox({ theme, query }),
        Picked: ({ value }) => Message.PickedComboboxOption({ theme, value }),
      },
    }),
  ]);

const commandMenuPreview = ({ openCommandMenu }: Model, h: GalleryHtml) =>
  preview(h, "command-menu", "Command menu", (theme) => {
    const id = `gallery-command-${theme}`;
    const triggerId = `${id}-button`;
    const open = openCommandMenu === theme;
    const dismiss = () =>
      Message.ChangedCommandMenuOpen({ theme, open: false });
    return [
      button(h, {
        id: triggerId,
        label: "Open commands",
        variant: "ghost",
        size: "sm",
        dialogId: id,
        expanded: open,
        onPress: Message.ChangedCommandMenuOpen({ theme, open: true }),
      }),
      ModalDialog(h, {
        key: id,
        props: {
          config: {
            id,
            triggerId,
            title: "Command menu",
            showHeader: false,
            padded: false,
            open,
            pending: false,
            contentInSlots: true,
          },
        },
        slots: {
          content:
            open &&
            CommandMenu(h, {
              props: {
                config: {
                  id: `${id}-search`,
                  items: previewCommands,
                  searchLabel: "Search commands",
                  listLabel: "Commands",
                  emptyMessage: "No commands found.",
                  searchAtTop: true,
                  readOnly: false,
                },
              },
              onEmit: { Picked: dismiss, Queried: () => undefined },
            }),
        },
        onEmit: { Dismissed: dismiss, Closed: () => undefined },
      }),
    ];
  });

const alertDialogPreview = ({ alert: current }: Model, h: GalleryHtml) =>
  preview(h, "alert-dialog", "Alert dialog", (theme) => {
    const id = `gallery-alert-dialog-${theme}`;
    const example = current?.theme === theme ? current : null;
    return [
      h.div.class("component-gallery-dialog-actions").children(
        ...alertExamples.map(({ state, label }) =>
          button(h, {
            id: `${id}-${state}-button`,
            label,
            variant: "ghost",
            size: "sm",
            dialogId: id,
            expanded: example?.open === true && example.triggerState === state,
            onPress: Message.OpenedAlertExample({ theme, state }),
          }),
        ),
      ),
      AlertDialog(h, {
        key: id,
        props: {
          config: {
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
          },
        },
        onEmit: {
          Confirmed: () => Message.ConfirmedAlertExample(),
          Dismissed: () => Message.DismissedAlertExample(),
          Closed: () => undefined,
        },
      }),
    ];
  });

const dialogPreview = ({ dialog }: Model, h: GalleryHtml) =>
  preview(h, "dialog", "Dialog", (theme) => {
    const id = `gallery-dialog-${theme}`;
    const triggerId = `${id}-button`;
    const errorId = `${id}-error`;
    const example = dialog?.theme === theme ? dialog : null;
    const open = example?.open ?? false;
    const pending = example?.pending ?? false;
    const error = example?.error ?? null;
    return [
      button(h, {
        id: triggerId,
        label: "Edit document name",
        variant: "ghost",
        size: "sm",
        dialogId: id,
        expanded: open,
        onPress: Message.OpenedDialogExample({ theme }),
      }),
      ModalDialog(h, {
        key: id,
        props: {
          config: {
            id,
            triggerId,
            open,
            pending,
            title: "Edit document name",
            contentInSlots: true,
          },
        },
        slots: {
          content: h.form
            .class(dialogFormClassName)
            .on("submit", Message.SubmittedDialogExample(), {
              preventDefault: "always",
            })
            .children(
              h.label
                .class(fieldClassNames.root)
                .attr("data-slot", "field")
                .children(
                  h.span
                    .class(fieldClassNames.label)
                    .attr("data-slot", "field-label")
                    .children("Document name"),
                  h.input
                    .class(inputClassName)
                    .attrs({
                      autofocus: "",
                      "data-slot": "input",
                      readonly: pending ? "" : undefined,
                      "aria-invalid": error ? "true" : "false",
                      "aria-describedby": error ? errorId : undefined,
                    })
                    .value(example?.name ?? "")
                    .on("input", ({ value }) =>
                      Message.ChangedDialogName({ name: value }),
                    ),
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
              h.div
                .class(dialogFooterClassName)
                .attr("data-slot", "dialog-footer")
                .children(
                  button(h, {
                    label: "Cancel",
                    variant: "outline",
                    disabled: pending,
                    onPress: Message.DismissedDialogExample(),
                  }),
                  button(h, {
                    type: "submit",
                    label: pending ? "Saving…" : "Save name",
                    loading: pending,
                  }),
                ),
            ),
        },
        onEmit: {
          Dismissed: () => Message.DismissedDialogExample(),
          Closed: () => undefined,
        },
      }),
    ];
  });

const drawerPreview = (model: Model, h: GalleryHtml) =>
  preview(h, "drawer", "Drawer", (theme) => {
    const id = `gallery-drawer-${theme}`;
    const triggerId = `${id}-button`;
    const open = model.drawerOpen[theme];
    return [
      button(h, {
        id: triggerId,
        label: "Calendar display",
        variant: "ghost",
        size: "sm",
        dialogId: id,
        expanded: open,
        onPress: Message.ChangedDrawerOpen({ theme, open: true }),
      }),
      NavigationDrawer(h, {
        key: id,
        props: {
          config: {
            id,
            triggerId,
            open,
            title: "Calendar display",
            hasHeaderActions: false,
            contentInSlots: true,
          },
        },
        slots: { content: calendarOptions(h, model, id) },
        onEmit: {
          Dismissed: () => Message.ChangedDrawerOpen({ theme, open: false }),
          Closed: () => undefined,
        },
      }),
    ];
  });

const toastPreview = ({ toastPreview }: Model, h: GalleryHtml) =>
  preview(h, "toast", "Toast", (theme) => [
    h.div.class("component-gallery-dialog-actions").children(
      ...ToastExample.literals.map((example) =>
        button(h, {
          variant: "ghost",
          size: "sm",
          label: example,
          onPress: Message.ShowToastExample({ theme, example }),
        }),
      ),
    ),
    toastPreview?.theme === theme &&
      ToastStack(h, {
        key: theme,
        props: {
          config: {
            id: `gallery-toast-${theme}`,
            entries: toastPreview.entries,
            limit: defaultToastLimit,
          },
        },
        onEmit: {
          Dismissed: ({ id }) => Message.DismissToastExample({ theme, id }),
          Activated: ({ id }) => Message.UndoToastExample({ theme, id }),
        },
      }),
  ]);

export const ComponentGallery = Html.component({
  name: "ComponentGallery",
  model: Model,
  message: Message,
}).make({
  init: () => initial,
  update: ($, message) => {
    const model = $.model;
    const next = transition(model, message);
    if (message._tag === "SubmittedButtonExample" && next !== model)
      return $.set(next).run(SaveButtonExample.make({ theme: message.theme }));
    if (next.dialog?.pending && !model.dialog?.pending)
      return $.set(next).run(SaveDialogExample.make({ id: next.dialog.id }));
    if (
      next.alert?.open &&
      next.alert.state === "pending" &&
      next.alert !== model.alert
    )
      return $.set(next).run(FinishAlertExample.make({ id: next.alert.id }));
    return next;
  },
  view: (h, model) =>
    h.main
      .class("component-gallery")
      .onMount(WatchTodayShortcut())
      .children(
        h.div.class("component-gallery-content").children(
          h.header.children(
            h.a
              .attr("href", workspacePath)
              .class(buttonClassName({ variant: "ghost", size: "sm" }))
              .children(icon(h, ["M19 12H5m7 7-7-7 7-7"]), "Workspace"),
            h.h1("Components"),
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
        ),
      ),
});
