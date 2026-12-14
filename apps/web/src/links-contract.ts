import type { Link } from "@orumai/core/links";

export const linksAccountHeader = "x-orumai-links-account";

export const orderSavedLinks = (links: Iterable<typeof Link.Type>) =>
  [...links].sort((a, b) => b.savedAt - a.savedAt || b.id.localeCompare(a.id));
