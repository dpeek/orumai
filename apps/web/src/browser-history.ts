export const locationChanged = "orumai:locationchange";

export const changeLocation = (
  mode: "push" | "replace",
  href: string,
  state: unknown = {},
) => {
  if (mode === "push") history.pushState(state, "", href);
  else history.replaceState(state, "", href);
  window.dispatchEvent(new Event(locationChanged));
};

export const requestedHref = (event: MouseEvent) => {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  )
    return;
  const link = event
    .composedPath()
    .find((node) => node instanceof HTMLAnchorElement);
  if (
    !link?.href ||
    (link.target && link.target !== "_self") ||
    link.hasAttribute("download")
  )
    return;
  const url = new URL(link.href);
  if (url.protocol === "http:" || url.protocol === "https:") return url.href;
};
