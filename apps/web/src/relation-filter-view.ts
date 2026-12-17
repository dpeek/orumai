import {
  button,
  circleXIconPaths,
  commandMenu,
  Dialog,
  linkIconPaths,
  mailIconPaths,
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
import { itemCatalog } from "./items-contract.ts";
import {
  Message,
  type Model,
  type PrivateModel,
  PrivateMessage,
  privateTriggerId,
  type RelationWorkspace,
  selectedTitle,
  targetKind,
  toDialog,
  triggerId,
  workspaceChoices,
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
    workspaces = [{ id: "", name: "", initial: true, index }],
    failed,
    selected,
    selectedWorkspaceId,
    taskRelation,
    toParentMessage,
  }: {
    model: Model;
    index: ItemIndex | null;
    workspaces?: readonly RelationWorkspace[];
    failed: boolean;
    selected: string | null;
    selectedWorkspaceId?: string | undefined;
    taskRelation?: TaskRelation | null;
    toParentMessage: (message: Message) => ParentMessage;
  },
  h: HtmlBuilder<ParentMessage>,
): Html => {
  const source = workspaces.find((workspace) =>
    selectedWorkspaceId
      ? !workspace.initial && workspace.id === selectedWorkspaceId
      : workspace.initial,
  );
  const title = selected
    ? selectedTitle(source?.index ?? null, !source || failed, selected)
    : null;
  const applied = relationshipLabel(taskRelation ?? null);
  const label = title === null ? applied : `${applied} ${title}`;
  const clearLabel = `Clear ${applied} filter`;
  const { query, relationType } = model;
  const target = targetKind(relationType);
  const noun = target ? itemCatalog[target].plural.toLowerCase() : "items";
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
            const { items, groups } = workspaceChoices(
              workspaces,
              query,
              relationType,
            );
            const picker = commandMenu(
              {
                id: `relation-filter-picker-${relationType ?? "related"}`,
                query,
                searchLabel: target ? `Search ${noun}` : itemSearchLabel,
                searchAtTop: taskRelation === undefined,
                listLabel: relationshipLabel(relationType),
                maxLength: searchQueryLimit,
                emptyMessage:
                  workspaces.length > 0 &&
                  !workspaces.some(({ index }) => index)
                    ? failed
                      ? "Items are unavailable. Reconnect to try again."
                      : "Loading items…"
                    : query.trim()
                      ? `No matching ${noun}.`
                      : `No ${noun} yet.`,
                groups,
                items: items.map(({ value, group, kind, title }) => ({
                  value,
                  ...(group && { group }),
                  label: title,
                  detail: itemLabels[kind],
                  iconPaths: itemIcons[kind],
                })),
                onQuery: (query) =>
                  toParentMessage(
                    Message.ChangedQuery({ query, relationType }),
                  ),
                onPick: (value) => {
                  const item = items.find((row) => row.value === value);
                  return toParentMessage(
                    Message.Picked({
                      id: item?.id ?? "",
                      ...(item?.workspaceId && {
                        workspaceId: item.workspaceId,
                      }),
                      relationType,
                    }),
                  );
                },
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

export const privateControl = <ParentMessage>(
  model: PrivateModel,
  kind: "mail" | "workspace",
  toParent: (message: PrivateMessage) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
): Html => {
  if (!model.access && !model.selection) return h.empty;
  const title = model.members && model.selection?.title;
  const label =
    (model.selection?.reference.source ?? kind) === "mail"
      ? "Related to Mail"
      : "Related to item";
  const applied = title ? `${label}: ${title}` : label;
  const { dialog, query } = model.picker;
  return h.div(
    [h.Class("relation-filter")],
    [
      button(
        {
          variant: model.selection ? "subtle" : "ghost",
          size: "sm",
          attributes: [h.Id(privateTriggerId), h.Title(applied)],
          ariaLabel: applied,
          disabled: !model.access,
          dialogId: dialog.id,
          onClick: toParent(PrivateMessage.Open({ kind })),
          children: [
            ...(kind === "mail" ? [outlineIcon(h, mailIconPaths)] : []),
            h.span([h.Class("relation-filter-title")], [title || label]),
          ],
        },
        h,
      ),
      model.selection
        ? button(
            {
              variant: "ghost",
              size: "icon-sm",
              ariaLabel: "Clear private Related filter",
              onClick: toParent(PrivateMessage.Clear()),
              children: [outlineIcon(h, circleXIconPaths)],
            },
            h,
          )
        : h.empty,
      Dialog.view(
        {
          model: dialog,
          title: label,
          padded: false,
          showHeader: false,
          content: () =>
            commandMenu(
              {
                id: "private-relation-filter-picker",
                query,
                searchLabel:
                  kind === "mail"
                    ? "Search Mail conversations"
                    : itemSearchLabel,
                listLabel: label,
                maxLength: searchQueryLimit,
                emptyMessage: model.choiceRequest
                  ? "Searching…"
                  : model.choices === null
                    ? "Related items are unavailable."
                    : "No matching items.",
                items: (model.choices ?? []).map(({ id, kind, title }) => ({
                  value: id,
                  label: title,
                  detail:
                    kind === "mail-conversation"
                      ? "Conversation"
                      : itemLabels[kind],
                  iconPaths:
                    kind === "mail-conversation"
                      ? mailIconPaths
                      : itemIcons[kind],
                })),
                onQuery: (query) =>
                  toParent(PrivateMessage.ChangedQuery({ query, kind })),
                onPick: (id) => toParent(PrivateMessage.Picked({ id })),
              },
              h,
            ),
          toParentMessage: (message) =>
            toParent(PrivateMessage.GotDialog({ message })),
        },
        h,
      ),
    ],
  );
};
