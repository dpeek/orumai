const isEditable = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.closest(
      'input, textarea, select, [role="textbox"], [role="combobox"]',
    ) !== null);

const activeModalSelector =
  'dialog:modal, dialog[open][aria-modal="true"], [data-open][aria-modal="true"]:is([role="dialog"], [role="alertdialog"])';

export const matchesShortcut = (
  event: KeyboardEvent,
  key: string,
  shiftKey = false,
) =>
  event.key.toUpperCase() === key &&
  !event.defaultPrevented &&
  !event.isComposing &&
  !event.repeat &&
  !event.altKey &&
  !event.ctrlKey &&
  !event.metaKey &&
  event.shiftKey === shiftKey &&
  !document.querySelector(activeModalSelector);

export const isShortcut = (
  event: KeyboardEvent,
  key: string,
  shiftKey = false,
) =>
  matchesShortcut(event, key, shiftKey) &&
  !isEditable(event.target) &&
  !isEditable(document.activeElement);
