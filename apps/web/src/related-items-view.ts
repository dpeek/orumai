import {
  alert,
  button,
  circleXIconPaths,
  commandMenu,
  Dialog,
  linkIconPaths,
  outlineIcon,
  plusIcon,
  visuallyHiddenStatus,
} from "@orumai/ui";
import { Submodel } from "foldkit";
import { itemIcons, itemListSection } from "./item-detail.ts";
import { workspaceRetryButton } from "./workspace.ts";
import { searchQueryLimit } from "./search-contract.ts";
import {
  choices,
  linkButtonId,
  Message,
  type Model,
  toDialog,
  unlinkButtonId,
} from "./related-items.ts";

export const view = Submodel.defineView<
  Model,
  Message,
  { href?: (id: string) => string }
>((model, { href }, h) => {
  const pending = model.write !== null;
  const kind = "file";
  const rows = (model.items ?? []).flatMap(({ id, title, kind: itemKind }) =>
    itemKind === kind ? [{ id, title, kind: itemKind }] : [],
  );
  return h.div(
    [h.Class("related-items")],
    [
      itemListSection(
        {
          title: "Files",
          count: model.items ? rows.length : undefined,
          actions: [
            button(
              {
                variant: "ghost",
                size: "sm",
                attributes: [h.Id(linkButtonId(model.id, kind))],
                focusableWhenDisabled: true,
                disabled: !model.items || pending,
                onClick: Message.Add({ kind }),
                dialogId: model.dialog.id,
                children: [
                  rows.length
                    ? plusIcon(h, "16")
                    : outlineIcon(h, linkIconPaths),
                  "Link file",
                ],
              },
              h,
            ),
          ],
          rows,
          key: (row) => row.id,
          href: href && ((row) => href(row.id)),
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
                onClick: Message.Unlink({ id: row.id, kind }),
                children: [outlineIcon(h, circleXIconPaths)],
              },
              h,
            ),
        },
        h,
      ),
      visuallyHiddenStatus(pending ? "Updating related files…" : null, h),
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
          message: model.loadError ? "Could not refresh related files." : null,
          severity: "error",
          announcement: "status",
          action: model.loadError
            ? workspaceRetryButton(Message.Refresh(), h)
            : undefined,
        },
        h,
      ),
      Dialog.view(
        {
          model: model.dialog,
          title: "Link file",
          pending,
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
                    searchLabel: "Search files",
                    listLabel: "Files to link",
                    maxLength: searchQueryLimit,
                    readOnly: pending,
                    emptyMessage: pending
                      ? "Linking…"
                      : model.searchError
                        ? "Could not search files. Try again."
                        : !model.matches
                          ? "Searching…"
                          : model.query.trim()
                            ? "No matching files."
                            : "No more recent files. Search by title.",
                    items: pending
                      ? []
                      : choices(model).map(({ id, title }) => ({
                          value: id,
                          label: title,
                          iconPaths: itemIcons.file,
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
      ),
    ],
  );
});
