import { Html as BrowserHtml } from "effect/ui/html";
import { combobox } from "@orumai/ui";
import type { Tag } from "./items-contract.ts";
import { clearTagChoice, createTagPrefix, tagChoices } from "./tag-picker.ts";

type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const tagIcon = ["M20 13.5 13.5 20 4 10.5V4h6.5zM8 8h.01"];
type TagComboboxOptions = {
  id: string;
  open: boolean;
  query: string;
  tags: readonly Tag[];
  tagIds: readonly string[];
  item?: "task" | "file" | "document";
  compact?: boolean;
  disabled?: boolean;
  allowCreate?: boolean;
  creatingDisabled?: boolean;
  error?: string | null;
  triggerClassName?: string;
};

export const tagComboboxConfig = (props: TagComboboxOptions) => {
  const { tags, tagIds, query } = props;
  const names = tags
    .filter(({ id }) => tagIds.includes(id))
    .map(({ name }) => name);
  const summary =
    names.length <= 1 ||
    (names.length === 2 && names.every((name) => name.length <= 10))
      ? names.join(", ") || "Add tags"
      : `${names.length} tags`;
  const { choices, error } = tagChoices(
    query,
    tagIds,
    tags,
    props.item,
    props.allowCreate,
  );
  const items = choices.map(({ id, name, disabled }) => ({
    value: id,
    label: name,
    disabled:
      disabled ||
      (props.creatingDisabled === true && id.startsWith(createTagPrefix)),
    ...(id.startsWith(createTagPrefix) ? { action: "create" as const } : {}),
  }));
  return {
    id: props.id,
    label: "Tags",
    triggerLabel: `Tags: ${names.join(", ") || "Add tags"}`,
    triggerText: props.compact ? (names[0] ?? "Add tags") : summary,
    triggerSuffix:
      props.compact && names.length > 1 ? `+${names.length - 1}` : undefined,
    triggerTextClassName: "task-property-label",
    compact: props.compact,
    triggerIconPaths: tagIcon,
    triggerClassName: props.triggerClassName,
    searchLabel: "Search tags",
    emptyMessage: "No matching tags.",
    open: props.open,
    disabled: props.disabled ?? false,
    selected: tagIds,
    feedback: props.error ?? error,
    items:
      query.trim() === "" && tagIds.length
        ? [
            ...items,
            {
              value: clearTagChoice,
              label: "Clear all tags",
              action: "clear" as const,
            },
          ]
        : items,
  };
};

export const tagCombobox = <Message>(
  props: TagComboboxOptions & {
    onOpenChange: (open: boolean) => Message;
    onQuery: (query: string) => Message;
    onPick: (value: string) => Message;
  },
  h: HtmlBuilder<Message>,
) =>
  combobox(
    {
      ...tagComboboxConfig(props),
      onOpenChange: props.onOpenChange,
      onQuery: props.onQuery,
      onPick: props.onPick,
    },
    h,
  );
