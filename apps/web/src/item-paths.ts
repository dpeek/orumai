import { filePath } from "./files-contract.ts";
import {
  savedLinkPath,
  tagPath,
  type ItemKind,
  type ItemSummary,
} from "./items-contract.ts";
import { contactPath } from "./people-contract.ts";
import { savedViewPath } from "./saved-views-contract.ts";
import { taskPath, taskProjectPath } from "./tasks-contract.ts";

const itemPaths = {
  contact: contactPath,
  file: filePath,
  link: savedLinkPath,
  tag: tagPath,
  project: taskProjectPath,
  task: taskPath,
  view: savedViewPath,
} satisfies Record<ItemKind, (id: string) => string>;

export const itemHref = ({ kind, id }: Pick<ItemSummary, "kind" | "id">) =>
  itemPaths[kind](id);
