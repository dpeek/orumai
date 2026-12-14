export const activeModalSelector =
  'dialog:modal, dialog[open][aria-modal="true"], [data-open][aria-modal="true"]:is([role="dialog"], [role="alertdialog"])';

// A single live region follows the active modal. The queue stays in the app Model.
export const placeNotificationHost = (element: HTMLElement) => {
  const home = element.parentElement!;
  const document = element.ownerDocument;
  let opened: HTMLElement[] = [];
  const reconcile = (records: MutationRecord[] = []) => {
    const candidates = [
      ...document.querySelectorAll<HTMLElement>(activeModalSelector),
    ];
    opened = opened.filter((dialog) => candidates.includes(dialog));
    for (const record of records) {
      if (
        (record.attributeName === "open" ||
          record.attributeName === "data-open") &&
        record.target instanceof HTMLElement &&
        candidates.includes(record.target)
      ) {
        opened = opened.filter((dialog) => dialog !== record.target);
        opened.push(record.target);
      }
    }
    for (const dialog of candidates)
      if (!opened.includes(dialog)) opened.push(dialog);
    const parent = opened.at(-1) ?? home;
    if (element.parentElement === parent) return;
    const active = document.activeElement;
    const restore =
      active instanceof HTMLElement && element.contains(active) ? active : null;
    parent.append(element);
    restore?.focus({ preventScroll: true });
  };
  const observer = new MutationObserver(reconcile);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["open", "data-open", "aria-modal"],
  });
  reconcile();
  return () => {
    observer.disconnect();
    element.remove();
  };
};
