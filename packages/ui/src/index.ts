import { appName } from "@orumai/core";
import { Schema } from "effect";
import { Runtime } from "foldkit";
import type { Document, HtmlBuilder } from "foldkit/html";

export { avatar, createAvatar } from "./avatar.ts";
export { actionBar } from "./action-bar.ts";
export {
  alert,
  createAlert,
  type AlertAnnouncement,
  type AlertSeverity,
} from "./alert.ts";
export { alertDialog, registerAlertDialog } from "./alert-dialog.ts";
export { avatarGroup } from "./avatar-group.ts";
export { badge } from "./badge.ts";
export { bubble } from "./bubble.ts";
export { button, buttonClassName } from "./button.ts";
export { buttonGroup, createButtonGroup } from "./button-group.ts";
export {
  calendarPicker,
  calendarPickerView,
  CalendarPickerView,
  registerCalendarPicker,
} from "./calendar-picker.ts";
export { checkbox, registerCheckbox } from "./checkbox.ts";
export {
  collection,
  collectionGroups,
  collectionLink,
  linkedCollection,
  type CollectionColumn,
} from "./collection.ts";
export { colorPicker, registerColorPicker } from "./color-picker.ts";
export {
  commandMenu,
  createCommandMenu,
  registerCommandMenu,
} from "./command-menu.ts";
export { detailHeader, detailProperties, detailSection } from "./detail.ts";
export * as Dialog from "./dialog.ts";
export { dialogFooter } from "./dialog-surface.ts";
export { layerContentAttribute, layerContentMarker } from "./layer-content.ts";
export {
  dialogFormClassName,
  modalDialog,
  registerModalDialog,
} from "./modal-dialog.ts";
export {
  navigationDrawer,
  registerNavigationDrawer,
} from "./navigation-drawer.ts";
export * as DropdownMenu from "./dropdown-menu.ts";
export { empty } from "./empty.ts";
export {
  createField,
  createFieldGroup,
  field,
  fieldClassNames,
  input,
  asyncSaveInput,
  inputClassName,
  inputGroupControlClassName,
  textarea,
} from "./field.ts";
export { createFileInput, fileInput } from "./file-input.ts";
export { insetFocusRingClassName } from "./focus-ring.ts";
export {
  backIcon,
  buildingIconPaths,
  calendarIconPaths,
  chatIconPaths,
  circleCheckIconPaths,
  circleDashedIconPaths,
  circleDotDashedIconPaths,
  circleXIconPaths,
  clockIconPaths,
  cloudIconPaths,
  editIconPaths,
  ellipsisIcon,
  ellipsisIconPaths,
  filesIconPaths,
  flameIconPaths,
  hashIconPaths,
  linkIconPaths,
  listFilterIconPaths,
  lockIconPaths,
  mailIconPaths,
  messageCircleIconPaths,
  noiseIconPath,
  outlineIcon,
  peopleIconPaths,
  plusIcon,
  plusIconPaths,
  searchIconPaths,
  signalHighIconPaths,
  signalLowIconPaths,
  signalMediumIconPaths,
  squareChartGanttIconPaths,
  taskIconPaths,
  trashIconPaths,
  uploadIconPaths,
  userCheckIconPaths,
} from "./icons.ts";
export { createInputGroup } from "./input-group.ts";
export {
  item,
  itemClassName,
  itemClassNames,
  itemDisclosure,
  itemGroup,
  type ItemProps,
} from "./item.ts";
export * as ItemActionMenu from "./item-action-menu.ts";
export { kbd } from "./kbd.ts";
export { marker } from "./marker.ts";
export { combobox, registerCombobox } from "./combobox.ts";
export { createNativeSelect, nativeSelect } from "./native-select.ts";
export {
  navigationLinks,
  registerSidebarDisclosure,
  sidebarClassNames,
  sidebarDisclosure,
  sidebarGroup,
  sidebarLabel,
  sidebarItemClassName,
  sidebarRow,
  unreadBadge,
} from "./navigation.ts";
export { orumaiLogo } from "./orumai-logo.ts";
export * as Popover from "./popover.ts";
export { registerPopover } from "./popover.ts";
export { skeleton } from "./skeleton.ts";
export { spinner, spinnerIcon } from "./spinner.ts";
export { visuallyHiddenStatus } from "./status.ts";
export { themeBoundaryClassName } from "./theme.ts";
export { compactToggleClassName } from "./toggle.ts";
export { toolbar, toolbarClassName } from "./toolbar.ts";
export * as Tooltip from "./tooltip.ts";
export { registerToastStack, toastStack } from "./toast.ts";
export { ToastStackEntry } from "./toast-entry.ts";
export { timestamp } from "./timestamp.ts";
export { documentTypography } from "./typography.ts";
export { viewToggleGroup } from "./view-switch.ts";

const Model = Schema.Struct({ title: Schema.String });
type Model = typeof Model.Type;

const init: Runtime.ApplicationInit<Model, never> = () => ({
  model: { title: appName },
});

const view = (model: Model, h: HtmlBuilder<never>): Document => ({
  title: model.title,
  body: h.main([], [h.h1([], [model.title])]),
});

export function mountOrumai(container: HTMLElement) {
  Runtime.run(
    Runtime.makeApplication({
      Model,
      init,
      update: (model) => ({ model }),
      view,
      container,
    }),
  );
}
