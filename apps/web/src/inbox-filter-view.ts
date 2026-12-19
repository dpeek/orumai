import type { Html } from "effect/ui/html";
import { type FilterCategory, effectFilterMenu } from "./filter-menu.ts";
import { mailFilterCount, MailReadFilter } from "./inbox-contract.ts";
import { Message, type Model } from "./inbox-filters.ts";
import { displayName, primaryEmail } from "./people.ts";

const statusLabels = { all: "All", read: "Read", unread: "Unread" };
const names = new Intl.Collator(undefined, { sensitivity: "base" });

const contactCategory = (
  model: Model,
  category: "people" | "companies",
): FilterCategory<typeof Message.Type> => {
  const label = category === "people" ? "People" : "Companies";
  const kind = category === "people" ? "person" : "company";
  const items = (model.contacts ?? [])
    .filter((person) => (person.kind ?? "person") === kind)
    .sort(
      (a, b) =>
        names.compare(displayName(a), displayName(b)) ||
        names.compare(primaryEmail(a), primaryEmail(b)),
    )
    .map((person) => ({
      id: person.id,
      label: displayName(person),
      keywords: [
        ...person.addresses,
        ...person.managedAddresses,
        ...(person.domains ?? []),
      ],
      checked: model.selection[category].includes(person.id),
      message: Message.ToggledContact({ category, id: person.id }),
    }));
  return {
    id: category,
    label,
    searchLabel: `Search ${category}`,
    searchFilter: model.contactsFailed ? null : undefined,
    emptyMessage:
      model.contacts === null
        ? `Loading ${category}…`
        : items.length
          ? `No matching ${category}.`
          : `No ${category} yet.`,
    items: model.contactsFailed
      ? [
          {
            id: "retry",
            label: `Could not load ${category}. Retry`,
            message: Message.RetriedContacts(),
          },
        ]
      : items,
  };
};

export const view = <Parent>(
  model: Model,
  readOnly: boolean,
  h: Html.H<Parent>,
  emit: (message: typeof Message.Type) => NoInfer<Parent>,
) =>
  effectFilterMenu(
    {
      model: model.menu,
      count: mailFilterCount(model.selection),
      categories: [
        {
          id: "status",
          label: "Status",
          radio: true,
          items: MailReadFilter.literals.map((status) => ({
            id: status,
            label: statusLabels[status],
            checked: model.selection.status === status,
            message: emit(Message.SelectedStatus({ status })),
          })),
        },
        ...(
          ["people", ...(readOnly ? [] : (["companies"] as const))] as const
        ).map((category) => {
          const data = contactCategory(model, category);
          return {
            ...data,
            items: data.items.map((item) => ({
              ...item,
              message: emit(item.message),
            })),
          };
        }),
      ],
      clear: emit(Message.Cleared()),
      onOpenChange: (open) => emit(Message.ChangedMenu({ open })),
      onSubmenuOpen: (category) => emit(Message.OpenedCategory({ category })),
    },
    h,
  );
