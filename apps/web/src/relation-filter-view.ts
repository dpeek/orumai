import { Html as BrowserHtml } from "effect/ui/html";
import type { View } from "effect/ui";
import { attribute } from "@orumai/ui/view-attributes";
import {
  button,
  circleXIconPaths,
  commandMenu,
  Dialog,
  linkIconPaths,
  mailIconPaths,
  outlineIcon,
} from "@orumai/ui";
import { itemIcons, itemLabel, itemSearchLabel } from "./item-detail.ts";
import {
  relationships,
  type TaskRelation,
  taskRelations,
} from "./item-relationships.ts";
import type { ItemIndex } from "./item-sync-contract.ts";
import type { ItemKind } from "./items-contract.ts";
import {
  Message,
  type Model,
  type PrivateModel,
  type PrivateKind,
  PrivateMessage,
  privateTriggerId,
  type RelationWorkspace,
  selectedTitle,
  toDialog,
  triggerId,
  workspaceChoices,
} from "./relation-filter.ts";
import { searchQueryLimit } from "./search-contract.ts";

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

const presentation = (kind: ItemKind | "mail-conversation") =>
  kind === "mail-conversation"
    ? { detail: "Conversation", iconPaths: mailIconPaths }
    : { detail: itemLabel(kind), iconPaths: itemIcons[kind] };

export const control = <ParentMessage>(
  {
    model,
    index,
    workspaces = [{ id: "", name: "", initial: true, index }],
    failed,
    selected,
    selectedWorkspaceId,
    taskRelation,
    privateFilter,
    loadingChoices = false,
    toParentMessage,
  }: {
    model: Model;
    index: ItemIndex | null;
    workspaces?: readonly RelationWorkspace[];
    failed: boolean;
    selected: string | null;
    selectedWorkspaceId?: string | undefined;
    taskRelation?: TaskRelation | undefined;
    loadingChoices?: boolean;
    privateFilter?: {
      target: PrivateKind;
      model: PrivateModel;
      onPick: (id: string) => ParentMessage;
    };
    toParentMessage: (message: Message) => ParentMessage;
  },
  h: HtmlBuilder<ParentMessage>,
): Html => {
  const source = workspaces.find((workspace) =>
    selectedWorkspaceId
      ? workspace.id === selectedWorkspaceId
      : workspace.initial,
  );
  const privateSelection = privateFilter?.model.selection;
  const reverse = privateFilter?.target === "workspace";
  const title = privateSelection
    ? privateFilter.model.members
      ? privateSelection.title
      : privateFilter.model.memberRequest
        ? "Loading…"
        : reverse
          ? "Unavailable item"
          : "Unavailable conversation"
    : selected
      ? selectedTitle(source?.index ?? null, !source || failed, selected)
      : null;
  // Existing saved task views can still carry a directional relationship.
  const applied = taskRelation
    ? taskRelations[taskRelation].label
    : relationships.related.forward;
  const label = title === null ? applied : `${applied} ${title}`;
  const clearLabel = `Clear ${applied} filter`;
  const { query } = model;
  return h.div.class("relation-filter").children([
    button(
      {
        variant: title !== null ? "subtle" : "ghost",
        size: title !== null ? "sm" : "icon-sm",
        attributes: [attribute("id", triggerId), attribute("title", label)],
        ariaLabel: label,
        dialogId: model.dialog.id,
        onClick: toParentMessage(Message.Open()),
        children: [
          outlineIcon(h, linkIconPaths),
          title === null
            ? null
            : taskRelation
              ? h.span
                  .class("relation-filter-selection")
                  .children([
                    h.span.class("relation-filter-type").children([applied]),
                    h.span.class("relation-filter-title").children([title]),
                  ])
              : h.span.class("relation-filter-title").children([title]),
        ],
      },
      h,
    ),
    title !== null
      ? button(
          {
            variant: "ghost",
            size: "icon-sm",
            ariaLabel: clearLabel,
            attributes: [attribute("title", clearLabel)],
            onClick: toParentMessage(Message.Clear()),
            children: [outlineIcon(h, circleXIconPaths)],
          },
          h,
        )
      : null,
    Dialog.view(
      {
        model: model.dialog,
        title: relationships.related.forward,
        padded: false,
        showHeader: false,
        content: () => {
          const { items, groups } = workspaceChoices(
            workspaces,
            query,
            privateFilter?.model,
            privateFilter?.target,
          );
          const loading =
            !reverse &&
            workspaces.length > 0 &&
            !workspaces.some(({ index, choices }) => index || choices);
          const emptyMessage = () => {
            if (loadingChoices || privateFilter?.model.choiceRequest)
              return "Searching…";
            if (
              reverse &&
              (!privateFilter.model.access ||
                privateFilter.model.choices === null)
            )
              return "Related items are unavailable.";
            if (loading)
              return failed
                ? "Items are unavailable. Reconnect to try again."
                : "Loading items…";
            if (
              privateFilter?.model.access &&
              privateFilter.model.choices === null
            )
              return "No matching items. Mail is unavailable.";
            return query.trim() ? "No matching items." : "No items yet.";
          };
          return commandMenu(
            {
              id: "relation-filter-picker",
              query,
              searchLabel:
                !reverse && privateFilter?.model.access
                  ? "Search items and Mail"
                  : itemSearchLabel,
              searchAtTop: true,
              listLabel: relationships.related.forward,
              maxLength: searchQueryLimit,
              emptyMessage: emptyMessage(),
              groups,
              items: items.map(({ value, group, kind, title }) => ({
                value,
                ...(group && { group }),
                label: title,
                ...presentation(kind),
              })),
              onQuery: (query) =>
                toParentMessage(Message.ChangedQuery({ query })),
              onPick: (value) => {
                const item = items.find((row) => row.value === value);
                if (privateFilter && item?.private)
                  return privateFilter.onPick(item.id);
                return toParentMessage(
                  Message.Picked({
                    id: item?.id ?? "",
                    ...(item?.workspaceId && {
                      workspaceId: item.workspaceId,
                    }),
                  }),
                );
              },
            },
            h,
          );
        },
        toParentMessage: (message) => toParentMessage(toDialog(message)),
      },
      h,
    ),
  ]);
};

export const privateControl = <ParentMessage>(
  model: PrivateModel,
  kind: "mail" | "workspace",
  toParent: (message: PrivateMessage) => ParentMessage,
  h: HtmlBuilder<ParentMessage>,
): Html => {
  if (!model.access && !model.selection) return null;
  const title = model.members && model.selection?.title;
  const label =
    (model.selection?.reference.source ?? kind) === "mail"
      ? "Related to Mail"
      : "Related to item";
  const applied = title ? `${label}: ${title}` : label;
  const { dialog, query } = model.picker;
  return h.div.class("relation-filter").children([
    button(
      {
        variant: model.selection ? "subtle" : "ghost",
        size: "sm",
        attributes: [
          attribute("id", privateTriggerId),
          attribute("title", applied),
        ],
        ariaLabel: applied,
        disabled: !model.access,
        dialogId: dialog.id,
        onClick: toParent(PrivateMessage.Open({ kind })),
        children: [
          ...(kind === "mail" ? [outlineIcon(h, mailIconPaths)] : []),
          h.span.class("relation-filter-title").children([title || label]),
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
      : null,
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
                kind === "mail" ? "Search Mail conversations" : itemSearchLabel,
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
                ...presentation(kind),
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
  ]);
};
