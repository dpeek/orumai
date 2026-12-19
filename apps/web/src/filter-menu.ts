import { Html as BrowserHtml } from "effect/ui/html";
import { DropdownMenu } from "@orumai/ui";
import { DropdownMenu as EffectDropdown } from "@orumai/ui/effect";
import type { Html } from "effect/ui/html";
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

export const filterIconPaths = ["M4 7h16M7 12h10m-7 5h4"] as const;

type FilterItem<Message> = {
  id: string;
  label: string;
  group?: string;
  checked?: boolean;
  keywords?: readonly string[];
  message: Message;
};

export type FilterCategory<Message> = {
  id: string;
  label: string;
  items: readonly FilterItem<Message>[];
  groups?: readonly { id: string; label: string }[];
  radio?: boolean;
  searchLabel?: string;
  searchFilter?: "contains" | null;
  emptyMessage?: string;
};

type FilterMenuProps<Message> = {
  model: typeof DropdownMenu.Model.Type;
  categories: readonly FilterCategory<Message>[];
  count: number;
  clear: Message;
  onSubmenuOpen?: (category: string) => Message;
  onOpenChange: (open: boolean) => Message;
};

export const filterMenuContent = <Message>(
  props: Pick<FilterMenuProps<Message>, "categories" | "count" | "clear">,
) => {
  const messages = new Map<string, Message>([["clear", props.clear]]);
  const content = {
    triggers: [
      {
        label: props.count ? `Filters, ${props.count} selected` : "Filters",
        iconPaths: filterIconPaths,
        badge: props.count ? String(props.count) : undefined,
      },
    ],
    items: [
      ...props.categories.map((category) => ({
        action: category.id,
        label: category.label,
        submenu: {
          searchLabel: category.searchLabel,
          emptyMessage: category.emptyMessage,
          options: category.searchLabel
            ? { autoHighlight: true, filter: category.searchFilter }
            : undefined,
          groups: category.radio
            ? [{ id: "choices", radio: true }]
            : category.groups,
          items: category.items.map(
            ({ id, label, checked, keywords, message, group }) => {
              const action = `${category.id}/${id}`;
              messages.set(action, message);
              return {
                action,
                label,
                keywords,
                checked,
                selection:
                  checked === undefined
                    ? undefined
                    : category.radio
                      ? ("radio" as const)
                      : ("checkbox" as const),
                group: category.radio ? "choices" : group,
                closeOnClick: false,
              };
            },
          ),
        },
      })),
      { action: "clear", label: "Clear filters", destructive: true },
    ],
  };
  return { ...content, messages };
};

export const filterMenu = <Message>(
  props: FilterMenuProps<Message>,
  h: HtmlBuilder<Message>,
) => {
  const { items, triggers, messages } = filterMenuContent(props);
  return DropdownMenu.actionMenu(
    {
      id: props.model.id,
      label: "Filters",
      open: props.model.isOpen,
      items,
      triggers,
      onOpenChange: (event) => props.onOpenChange(event._tag === "Opened"),
      onSubmenuOpen: props.onSubmenuOpen,
      onPick: (action) => messages.get(action)!,
    },
    h,
  );
};

export const effectFilterMenu = <Message>(
  props: FilterMenuProps<NoInfer<Message>>,
  h: Html.H<Message>,
) => {
  const { items, triggers, messages } = filterMenuContent(props);
  return EffectDropdown(h, {
    props: {
      menuId: props.model.id,
      label: "Filters",
      open: props.model.isOpen,
      content: { items, options: { side: "bottom", align: "end" } },
      triggers,
      triggerSize: "icon-sm",
      contextLabel: null,
      hideRowTrigger: false,
      rowLinkId: null,
    },
    onEmit: {
      Opened: () => props.onOpenChange(true),
      Closed: () => props.onOpenChange(false),
      Submenu: ({ action }) => props.onSubmenuOpen?.(action),
      Picked: ({ action }) => messages.get(action),
    },
  });
};
