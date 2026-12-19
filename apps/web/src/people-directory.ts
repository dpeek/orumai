import { Html as BrowserHtml } from "effect/ui/html";
import type { View } from "effect/ui";
import {
  applyAttributes,
  attribute,
  booleanAttribute,
  onRemove,
  key,
  onMount,
} from "@orumai/ui/view-attributes";
import {
  buildingIconPaths,
  button,
  Dialog,
  navigationDrawer,
  navigationLinks,
  outlineIcon,
  peopleIconPaths,
} from "@orumai/ui";
import { Mount as ElementMount } from "effect/ui";
import { itemDetail, type ItemDetailInputs } from "./item-detail.ts";
import {
  contactsListPath,
  type ContactKind,
  type Person,
} from "./people-contract.ts";
import {
  canDeleteContact,
  canEditContact,
  canLinkAddress,
  directoryContacts,
  displayName,
  isDirectoryListVisible,
  Message,
  type Model,
} from "./people.ts";
import {
  Detail,
  DetailActions,
  Editor,
  Feedback,
  hosted,
  List,
  sectionLabels,
} from "./people-view.ts";
import {
  type ScreenSwitcherInputs,
  screenHeader,
  screenHeaderBack,
  isWorkspaceSplit,
  WatchWorkspaceWidth,
  workspace,
  workspaceLayoutButton,
} from "./workspace.ts";

type Html = View.Content<any> | string | false | null | undefined;
type HtmlBuilder<Message> = BrowserHtml.H<Message>;

type DirectoryMessage = typeof Message.Type;
type Directory = (typeof Model.Type)["directory"];
type DirectoryFeedback = typeof Feedback.Type;

const directoryNavigation = <Parent>(
  section: ContactKind,
  h: HtmlBuilder<Parent>,
) =>
  navigationLinks(
    {
      label: "Contacts sections",
      variant: "sidebar",
      destinations: (["person", "company"] as const).map((kind) => ({
        href: contactsListPath(kind),
        label: sectionLabels[kind],
        icon: outlineIcon(
          h,
          kind === "person" ? peopleIconPaths : buildingIconPaths,
        ),
        current: kind === section,
      })),
    },
    h,
  );

const noFeedback: DirectoryFeedback = {
  error: null,
  loading: null,
  retry: false,
};

const loadFeedback = (
  directory: Directory,
  label: string,
): DirectoryFeedback => ({
  error:
    directory.source === "denied"
      ? "Contacts are unavailable for this account."
      : directory.listFailed
        ? `Could not load ${label}.`
        : null,
  loading:
    !directory.records && !directory.listFailed && directory.source !== "denied"
      ? `Loading ${label}…`
      : null,
  retry: directory.listFailed && directory.source === "fallback",
});

const contactActions = (directory: Directory, person: Person) => ({
  canEdit: canEditContact(directory, person),
  canDelete: canDeleteContact(directory, person),
});

const listView = <Parent>(
  directory: Directory,
  section: ContactKind,
  feedback: DirectoryFeedback,
  h: HtmlBuilder<Parent>,
  emit: (message: DirectoryMessage) => NoInfer<Parent>,
) =>
  applyAttributes(h.section, [
    attribute("class", "workspace-list people-list"),
    attribute("aria-label", sectionLabels[section]),
    booleanAttribute(
      "inert",
      !isDirectoryListVisible(directory) || directory.edit !== null,
    ),
    attribute("tabindex", -1),
    onRemove(h, emit(Message.UnmountedDirectory())),
  ]).children([
    h.div.class("workspace-results").children([
      hosted(
        List({
          contacts: directoryContacts(directory, section).map((person) => ({
            person,
            ...contactActions(directory, person),
          })),
          section,
          selected: directory.selected,
          activeMenu: directory.actions.row?.menu.isOpen
            ? directory.actions.row.key
            : null,
          feedback,
          empty: directory.records !== null && !directory.listFailed,
        }),
        h,
        emit,
      ),
    ]),
  ]);

const detailView = <Parent>(
  selected: string,
  person: Person | undefined,
  directory: Directory,
  feedback: DirectoryFeedback,
  isOwner: boolean,
  split: boolean,
  h: HtmlBuilder<Parent | { readonly _tag: "FocusUpdated" }>,
  emit: (message: DirectoryMessage) => NoInfer<Parent>,
  navigation?: () => readonly Html[],
  related?: ItemDetailInputs["related"],
  scopeKey?: string,
) => {
  const edit = directory.edit?.id === selected ? directory.edit : null;
  return itemDetail(
    {
      id: selected,
      kind: "contact",
      header:
        navigation &&
        screenHeader({ pane: "detail", navigation: navigation() }, h),
      body: {
        sections: [
          hosted(
            Detail({
              person: person ?? null,
              edit,
              editError: directory.editError,
              pending: directory.editRequest !== null,
              isOwner,
              split,
              ...(person
                ? contactActions(directory, person)
                : { canEdit: false, canDelete: false }),
              feedback,
              missing: Boolean(
                directory.records &&
                !directory.listRequest &&
                !directory.listFailed,
              ),
            }),
            h,
            emit,
            scopeKey,
          ),
        ],
        related: person && !person.self && !edit ? (related ?? null) : null,
      },
    },
    h,
  );
};

export const scopedDetail = <Parent>(
  directory: Directory,
  {
    person,
    isOwner,
    navigation,
    related,
    scopeKey,
  }: {
    person: Person;
    isOwner: boolean;
    navigation?: () => readonly Html[];
    related: ItemDetailInputs["related"];
    scopeKey: string;
  },
  h: HtmlBuilder<Parent | { readonly _tag: "FocusUpdated" }>,
  emit: (message: DirectoryMessage) => NoInfer<Parent>,
) =>
  detailView(
    person.id,
    person,
    directory,
    noFeedback,
    isOwner,
    false,
    h,
    emit,
    navigation,
    related,
    scopeKey,
  );

export const view = <Parent>(
  directory: Directory,
  {
    section,
    screenSwitcher,
    isOwner,
    related,
  }: ScreenSwitcherInputs & {
    section: ContactKind;
    isOwner: boolean;
    related: ItemDetailInputs["related"];
  },
  h: HtmlBuilder<Parent | { readonly _tag: "FocusUpdated" }>,
  emit: (message: DirectoryMessage) => NoInfer<Parent>,
) => {
  const { selected, folderSheet, layout } = directory;
  const drawerTriggerId = `${folderSheet.id}-button`;
  const split = isWorkspaceSplit(directory.layout);
  const listVisible = isDirectoryListVisible(directory);
  const person = directory.records?.find(({ id }) => id === selected);
  const currentSection = person?.kind ?? section;
  const backLabel = `Back to ${sectionLabels[currentSection]}`;
  const feedback = loadFeedback(
    directory,
    listVisible ? sectionLabels[currentSection].toLowerCase() : "the profile",
  );
  const toFolderSheetMessage = (message: typeof Dialog.Message.Type) =>
    emit(Message.GotFolderSheetMessage({ message }));
  return workspace(
    {
      className: "people-workspace",
      layout: split ? "split" : "stacked",
      attributes: [
        key("people-workspace"),
        onMount(ElementMount.map(WatchWorkspaceWidth(), emit)),
      ],
      header: screenHeader(
        {
          screenSwitcher,
          title:
            !listVisible && person
              ? displayName(person)
              : sectionLabels[currentSection],
          navigation: [
            ...(!listVisible
              ? [
                  screenHeaderBack(
                    {
                      href: contactsListPath(currentSection),
                      label: backLabel,
                    },
                    h,
                  ),
                ]
              : []),
            h.div.class("workspace-drawer-trigger").children([
              button(
                {
                  variant: "ghost",
                  size: "icon-sm",
                  ariaLabel: "Contact folders",
                  attributes: [
                    attribute("id", drawerTriggerId),
                    attribute("aria-expanded", folderSheet.isOpen),
                  ],
                  dialogId: folderSheet.id,
                  onClick: toFolderSheetMessage(Dialog.Message.RequestedOpen()),
                  children: [outlineIcon(h, ["M4 6h16M4 12h16M4 18h16"])],
                },
                h,
              ),
            ]),
          ],
          endControls: [
            workspaceLayoutButton(
              layout,
              emit(Message.ToggledDirectorySplitView()),
              h,
              directory.edit !== null,
            ),
          ],
        },
        h,
      ),
      detailHeader: split
        ? screenHeader(
            {
              pane: "detail",
              endControls: person
                ? [
                    hosted(
                      DetailActions({
                        ...contactActions(directory, person),
                        self: person.self,
                        editing: directory.edit?.id === selected,
                      }),
                      h,
                      emit,
                      person.id,
                    ),
                  ]
                : [],
            },
            h,
          )
        : null,
      sidebar: {
        switcher: screenSwitcher,
        content: directoryNavigation(currentSection, h),
      },
      list: listView(
        directory,
        currentSection,
        listVisible ? feedback : noFeedback,
        h,
        emit,
      ),
      ...(selected
        ? {
            detail: detailView(
              selected,
              person,
              directory,
              listVisible ? noFeedback : feedback,
              isOwner,
              split,
              h,
              emit,
              undefined,
              related,
            ),
          }
        : {}),
      hasSelection: selected !== null,
      sheet: navigationDrawer(
        {
          model: folderSheet,
          triggerId: drawerTriggerId,
          title: "Contact folders",
          content: directoryNavigation(currentSection, h),
          toParentMessage: toFolderSheetMessage,
        },
        h,
      ),
    },
    h,
  );
};

export const editorDialog = <Parent>(
  model: typeof Model.Type,
  isOwner: boolean,
  h: HtmlBuilder<Parent>,
  emit: (message: DirectoryMessage) => NoInfer<Parent>,
) => {
  const { person, address } = model;
  const title = model.linkSender
    ? "Link sender to a person"
    : model.creating
      ? model.kind === "company"
        ? "New company"
        : "New person"
      : person?.self || !address
        ? "Your profile"
        : model.kind === "company"
          ? "Company profile"
          : "Contact profile";
  const pending = model.saveRequest !== null;
  return Dialog.view(
    {
      model: model.dialog,
      title,
      pending,
      showCloseButton: false,
      content: () =>
        hosted(
          Editor({
            ready: model.ready,
            loading: model.loadRequest !== null,
            pending,
            error: model.error || null,
            person,
            address,
            kind: model.kind,
            suggestedName: model.suggestedName,
            suggestedDomains: model.suggestedDomains,
            editorKey: model.editorKey,
            linkSender: model.linkSender,
            linkPeople: model.linkPeople,
            canLink: canLinkAddress(model),
            isOwner,
          }),
          h,
          emit,
        ),
      toParentMessage: (message) => emit(Message.GotDialogMessage({ message })),
    },
    h,
  );
};
