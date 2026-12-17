import {
  alert,
  button,
  circleXIconPaths,
  commandMenu,
  detailSection,
  Dialog,
  collection,
  linkIconPaths,
  outlineIcon,
  plusIcon,
  visuallyHiddenStatus,
} from "@orumai/ui";
import { Submodel } from "foldkit";
import type { HtmlBuilder } from "foldkit/html";
import {
  itemIcons,
  itemKey,
  itemLabels,
  itemRow,
  itemSearchLabel,
} from "./item-detail.ts";
import {
  detailCollections,
  type DetailCollections,
} from "./detail-collections.ts";
import { itemCatalog, type ItemSummary } from "./items-contract.ts";
import { searchQueryLimit } from "./search-contract.ts";
import {
  choices,
  linkButtonId,
  Message,
  type Model,
  toDialog,
  unlinkButtonId,
} from "./related-items.ts";

const pickerDialog = (model: Model, h: HtmlBuilder<Message>) =>
  Dialog.view(
    {
      model: model.dialog,
      title: model.kind
        ? `Link ${itemLabels[model.kind].toLowerCase()}`
        : "Link an item",
      pending: model.write !== null,
      padded: false,
      showHeader: false,
      content: () =>
        h.div(
          [],
          [
            commandMenu(
              {
                id: `related-picker-${model.id}`,
                query: model.query,
                searchLabel: model.kind
                  ? `Search ${itemCatalog[model.kind].plural.toLowerCase()}`
                  : itemSearchLabel,
                listLabel: "Items to link",
                maxLength: searchQueryLimit,
                readOnly: model.write !== null,
                emptyMessage: model.write
                  ? "Linking…"
                  : model.searchError
                    ? "Could not search items. Try again."
                    : !model.matches
                      ? "Searching…"
                      : model.query.trim()
                        ? "No matching items."
                        : "No more recent items. Search by title.",
                items: model.write
                  ? []
                  : choices(model).map(({ id, kind, title }) => ({
                      value: id,
                      label: title,
                      detail: itemLabels[kind],
                      iconPaths: itemIcons[kind],
                    })),
                onQuery: (query) => Message.ChangedQuery({ query }),
                onPick: (id) => Message.Link({ id }),
              },
              h,
            ),
            alert(
              {
                message: model.writeError,
                severity: "error",
                announcement: "alert",
              },
              h,
            ),
          ],
        ),
      toParentMessage: toDialog,
    },
    h,
  );

const links = (
  model: Model,
  kind: ItemSummary["kind"] | null,
  rows: readonly ItemSummary[],
  h: HtmlBuilder<Message>,
  href?: (id: string) => string,
) => {
  const pending = model.write !== null;
  const scope = kind ? { kind } : {};
  const name = kind ? itemLabels[kind].toLowerCase() : "item";
  return detailSection(
    {
      title: kind ? itemCatalog[kind].plural : "Related",
      count: model.items ? rows.length : undefined,
      actions: [
        button(
          {
            variant: "ghost",
            size: "sm",
            attributes: [h.Id(linkButtonId(model.id, kind ?? undefined))],
            focusableWhenDisabled: true,
            disabled: !model.items || pending,
            onClick: Message.Add(scope),
            dialogId: model.dialog.id,
            children: [
              rows.length ? plusIcon(h, "16") : outlineIcon(h, linkIconPaths),
              `Link ${name}`,
            ],
          },
          h,
        ),
      ],
      content: [
        collection(
          {
            rows,
            key: itemKey,
            layout: "list",
            row: (row) => ({
              ...itemRow(row, h),
              ...(href && row.kind !== "view" ? { href: href(row.id) } : {}),
            }),
            action: (row) =>
              button(
                {
                  variant: "ghost",
                  size: "icon-sm",
                  ariaLabel: `Unlink ${row.title}`,
                  attributes: [
                    h.Title("Unlink item"),
                    h.Id(unlinkButtonId(model.id, row.id)),
                  ],
                  focusableWhenDisabled: true,
                  disabled: pending,
                  onClick: Message.Unlink({ id: row.id, ...scope }),
                  children: [outlineIcon(h, circleXIconPaths)],
                },
                h,
              ),
          },
          h,
        ),
      ],
    },
    h,
  );
};

export const view = Submodel.defineView<
  Model,
  Message,
  { collections: DetailCollections | undefined; href?: (id: string) => string }
>((model, { collections, href }, h) => {
  return h.div(
    [h.Class("related-items")],
    [
      ...detailCollections(model.items ?? [], collections).map(
        ({ kind, rows }) => links(model, kind, rows, h, href),
      ),
      visuallyHiddenStatus(model.write ? "Updating related items…" : null, h),
      alert(
        {
          message: model.dialog.isOpen ? null : model.writeError,
          severity: "error",
          announcement: "alert",
        },
        h,
      ),
      alert(
        {
          message: model.loadError ? "Could not refresh related items." : null,
          severity: "error",
          announcement: "status",
          action: model.loadError
            ? button(
                {
                  onClick: Message.Refresh(),
                  variant: "outline",
                  size: "sm",
                  children: ["Try again"],
                },
                h,
              )
            : undefined,
        },
        h,
      ),
      pickerDialog(model, h),
    ],
  );
});
