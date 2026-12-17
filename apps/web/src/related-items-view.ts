import {
  alert,
  button,
  circleXIconPaths,
  commandMenu,
  detailSection,
  Dialog,
  collection,
  linkIconPaths,
  mailIconPaths,
  outlineIcon,
  plusIcon,
  visuallyHiddenStatus,
} from "@orumai/ui";
import { Submodel } from "foldkit";
import type { Html, HtmlBuilder } from "foldkit/html";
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
import type { PrivateRelatedItem } from "./item-relations-contract.ts";
import { searchQueryLimit } from "./search-contract.ts";
import {
  choices,
  linkButtonId,
  Message,
  type Model,
  toDialog,
  unlinkButtonId,
} from "./related-items.ts";

const labels = { ...itemLabels, "mail-conversation": "Conversation" };
const icons = { ...itemIcons, "mail-conversation": mailIconPaths };
const plural = (kind: NonNullable<Model["kind"]>) =>
  kind === "mail-conversation"
    ? "Mail conversations"
    : itemCatalog[kind].plural;

const pickerDialog = (model: Model, h: HtmlBuilder<Message>) =>
  Dialog.view(
    {
      model: model.dialog,
      title: model.kind
        ? `Link ${labels[model.kind].toLowerCase()}`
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
                id: `related-picker-${model.privateOrigin ? "private-" : ""}${model.id}`,
                query: model.query,
                searchLabel: model.kind
                  ? `Search ${plural(model.kind).toLowerCase()}`
                  : itemSearchLabel,
                listLabel: "Items to link",
                maxLength: searchQueryLimit,
                readOnly: model.write !== null,
                emptyMessage: model.write
                  ? "Linking…"
                  : model.searchError
                    ? "Could not search items. Try again."
                    : !model.matches || (model.privateOrigin && model.load)
                      ? "Searching…"
                      : model.query.trim()
                        ? "No matching items."
                        : "No more recent items. Search by title.",
                items: model.write
                  ? []
                  : choices(model).map(({ id, kind, title }) => ({
                      value: id,
                      label: title,
                      detail: labels[kind],
                      iconPaths: icons[kind],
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
  kind: Model["kind"],
  rows: NonNullable<Model["items"]>,
  h: HtmlBuilder<Message>,
  href?: (row: (typeof rows)[number]) => string | undefined,
  additional?: Html,
) => {
  const pending = model.write !== null;
  const scope = kind ? { kind } : {};
  const name = kind ? labels[kind].toLowerCase() : "item";
  const canWrite = !model.privateOrigin || model.canWrite;
  return detailSection(
    {
      title:
        model.privateOrigin?.source === "mail" || !kind
          ? "Related"
          : plural(kind),
      count: model.items && !additional ? rows.length : undefined,
      actions: canWrite
        ? [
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
                  rows.length
                    ? plusIcon(h, "16")
                    : outlineIcon(h, linkIconPaths),
                  `Link ${name}`,
                ],
              },
              h,
            ),
          ]
        : [],
      content: [
        collection(
          {
            rows,
            key: (row) => ("reference" in row ? row.id : itemKey(row)),
            layout: "list",
            row: (row) =>
              "reference" in row
                ? {
                    href: href?.(row) ?? row.href,
                    title: row.title,
                    media: outlineIcon(h, icons[row.kind]),
                  }
                : {
                    ...itemRow(row, h),
                    ...(href && row.kind !== "view" ? { href: href(row) } : {}),
                  },
            action: !canWrite
              ? undefined
              : (row) =>
                  "reference" in row && !row.canUnlink
                    ? h.empty
                    : button(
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
        ...(additional ? [additional] : []),
      ],
    },
    h,
  );
};

export const view = Submodel.defineView<
  Model,
  Message,
  {
    collections: DetailCollections | undefined;
    href?: (id: string) => string;
    privateHref?: (item: typeof PrivateRelatedItem.Type) => string;
    additional?: () => Html | undefined;
  }
>((model, { collections, href, additional, privateHref }, h) => {
  if (model.privateOrigin && !model.endpoint) return h.empty;
  if (model.privateOrigin && !model.canWrite && !model.items?.length)
    return h.empty;
  return h.div(
    [h.Class("related-items")],
    [
      ...(model.privateOrigin
        ? [
            links(
              model,
              model.privateOrigin.source === "mail"
                ? null
                : "mail-conversation",
              model.items ?? [],
              h,
              (row) => ("reference" in row ? privateHref?.(row) : undefined),
            ),
          ]
        : detailCollections(
            (model.items ?? []).filter(
              (row): row is ItemSummary => row.kind !== "mail-conversation",
            ),
            collections,
          ).map(({ kind, rows }) =>
            links(
              model,
              kind,
              rows,
              h,
              href ? (row) => href(row.id) : undefined,
              kind === null ? additional?.() : undefined,
            ),
          )),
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
