import {
  button,
  circleXIconPaths,
  commandMenu,
  Dialog,
  linkIconPaths,
  nativeSelect,
  outlineIcon,
} from "@orumai/ui";
import { Schema } from "effect";
import type { Html, HtmlBuilder } from "foldkit/html";
import { itemIcons, itemLabels, itemSearchLabel } from "./item-detail.ts";
import {
  relationships,
  TaskRelation,
  taskRelations,
} from "./item-relationships.ts";
import type { ItemIndex } from "./item-sync-contract.ts";
import {
  choices,
  Message,
  type Model,
  selectedTitle,
  targetKind,
  toDialog,
  triggerId,
} from "./relation-filter.ts";
import { searchQueryLimit } from "./search-contract.ts";

const relationshipOptions = [
  { value: "related", label: relationships.related.forward },
  ...TaskRelation.literals.map((value) => ({
    value,
    label: taskRelations[value].label,
  })),
];

const relationshipLabel = (relation: TaskRelation | null) =>
  relation ? taskRelations[relation].label : relationships.related.forward;

export const control = <ParentMessage>(
  {
    model,
    index,
    failed,
    selected,
    taskRelation,
    toParentMessage,
  }: {
    model: Model;
    index: ItemIndex | null;
    failed: boolean;
    selected: string | null;
    taskRelation?: TaskRelation | null;
    toParentMessage: (message: Message) => ParentMessage;
  },
  h: HtmlBuilder<ParentMessage>,
): Html => {
  const title = selected ? selectedTitle(index, failed, selected) : null;
  const applied = relationshipLabel(taskRelation ?? null);
  const label = title === null ? applied : `${applied} ${title}`;
  const clearLabel = `Clear ${applied} filter`;
  const { query, relationType } = model;
  const target = targetKind(relationType);
  const noun = target ? `${target}s` : "items";
  return h.div(
    [h.Class("relation-filter")],
    [
      button(
        {
          variant: selected ? "subtle" : "ghost",
          size: selected ? "sm" : "icon-sm",
          attributes: [h.Id(triggerId), h.Title(label)],
          ariaLabel: label,
          dialogId: model.dialog.id,
          onClick: toParentMessage(
            Message.Open({ relationType: taskRelation ?? null }),
          ),
          children: [
            outlineIcon(h, linkIconPaths),
            title === null
              ? h.empty
              : taskRelation
                ? h.span(
                    [h.Class("relation-filter-selection")],
                    [
                      h.span([h.Class("relation-filter-type")], [applied]),
                      h.span([h.Class("relation-filter-title")], [title]),
                    ],
                  )
                : h.span([h.Class("relation-filter-title")], [title]),
          ],
        },
        h,
      ),
      selected
        ? button(
            {
              variant: "ghost",
              size: "icon-sm",
              ariaLabel: clearLabel,
              attributes: [h.Title(clearLabel)],
              onClick: toParentMessage(Message.Clear()),
              children: [outlineIcon(h, circleXIconPaths)],
            },
            h,
          )
        : h.empty,
      Dialog.view(
        {
          model: model.dialog,
          title:
            taskRelation === undefined
              ? relationships.related.forward
              : "Filter by relationship",
          padded: false,
          showHeader: false,
          content: () => {
            const picker = commandMenu(
              {
                id: `relation-filter-picker-${relationType ?? "related"}`,
                query,
                searchLabel: target ? `Search ${noun}` : itemSearchLabel,
                searchAtTop: taskRelation === undefined,
                listLabel: relationshipLabel(relationType),
                maxLength: searchQueryLimit,
                emptyMessage: !index
                  ? failed
                    ? "Items are unavailable. Reconnect to try again."
                    : "Loading items…"
                  : query.trim()
                    ? `No matching ${noun}.`
                    : `No ${noun} yet.`,
                items: choices(index, query, relationType).map(
                  ({ id, kind, title }) => ({
                    value: id,
                    label: title,
                    detail: itemLabels[kind],
                    iconPaths: itemIcons[kind],
                  }),
                ),
                onQuery: (query) =>
                  toParentMessage(
                    Message.ChangedQuery({ query, relationType }),
                  ),
                onPick: (id) =>
                  toParentMessage(Message.Picked({ id, relationType })),
              },
              h,
            );
            if (taskRelation === undefined) return picker;
            return h.div(
              [],
              [
                h.div(
                  [h.Class("relation-filter-selector")],
                  [
                    nativeSelect(
                      {
                        label: "Relationship",
                        value: model.relationType ?? "related",
                        options: relationshipOptions,
                        onChange: (value) =>
                          toParentMessage(
                            Message.ChangedRelation({
                              relationType: Schema.is(TaskRelation)(value)
                                ? value
                                : null,
                            }),
                          ),
                      },
                      h,
                    ),
                  ],
                ),
                picker,
              ],
            );
          },
          toParentMessage: (message) => toParentMessage(toDialog(message)),
        },
        h,
      ),
    ],
  );
};
