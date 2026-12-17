import {
  alert,
  buildingIconPaths,
  button,
  collection,
  Dialog,
  editIconPaths,
  empty,
  ItemActionMenu,
  navigationDrawer,
  navigationLinks,
  outlineIcon,
  peopleIconPaths,
  spinner,
  trashIconPaths,
} from "@orumai/ui";
import { Submodel } from "foldkit";
import type { Html, HtmlBuilder } from "foldkit/html";
import { itemDetail, type ItemDetailInputs } from "./item-detail.ts";
import {
  contactsListPath,
  contactPath,
  type ContactKind,
  type Person,
} from "./people-contract.ts";
import {
  canDeleteContact,
  canEditContact,
  contactActionMenu,
  contactActionsId,
  detailEditButtonId,
  directoryContacts,
  displayName,
  editForm,
  isDirectoryListVisible,
  Message,
  type Model,
  primaryEmail,
  profileAvatar,
  profileHeader,
  toContactActionMessage,
} from "./people.ts";
import {
  type ScreenSwitcherInputs,
  screenHeader,
  screenHeaderBack,
  isWorkspaceSplit,
  WatchWorkspaceWidth,
  workspace,
  workspaceLayoutButton,
} from "./workspace.ts";

type DirectoryMessage = typeof Message.Type;
type Directory = (typeof Model.Type)["directory"];

const sectionLabels = { person: "People", company: "Companies" };

const directoryNavigation = (
  section: ContactKind,
  h: HtmlBuilder<DirectoryMessage>,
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

const loadFeedback = (
  directory: Directory,
  label: string,
  h: HtmlBuilder<DirectoryMessage>,
): readonly Html[] => [
  alert(
    {
      message:
        directory.source === "denied"
          ? "Contacts are unavailable for this account."
          : directory.listFailed
            ? `Could not load ${label}.`
            : null,
      severity: "error",
      announcement: "alert",
      action:
        directory.listFailed && directory.source === "fallback"
          ? button(
              {
                variant: "outline",
                size: "sm",
                onClick: Message.RetriedDirectory(),
                children: ["Retry"],
              },
              h,
            )
          : undefined,
    },
    h,
  ),
  ...(!directory.records &&
  !directory.listFailed &&
  directory.source !== "denied"
    ? [h.div([h.Class("people-loading")], [spinner(`Loading ${label}…`, h)])]
    : []),
];

const personRow = (
  person: Person,
  directory: Directory,
  h: HtmlBuilder<DirectoryMessage>,
) => {
  const name = displayName(person);
  const email = primaryEmail(person);
  const subtitle =
    person.kind === "company" ? (person.domains?.[0] ?? email) : email;
  return {
    href: contactPath(person.id),
    title: name,
    description:
      subtitle && subtitle !== name ? h.span([], [subtitle]) : undefined,
    media: profileAvatar(h, person, email, {
      imageMounted: Message.Mounted(),
    }),
    attributes: ItemActionMenu.rowAttributes(h),
    linkAttributes: [
      ...ItemActionMenu.rowLinkAttributes(contactActionsId, person.id, h),
      ...(directory.selected === person.id ? [h.AriaCurrent("page")] : []),
    ],
  };
};

const personActions = (
  person: Person,
  directory: Directory,
  h: HtmlBuilder<DirectoryMessage>,
) => {
  const items = [
    {
      action: "open",
      label: "Open",
      iconPaths: ["M5 12h14m-6-6 6 6-6 6"],
      disabled: false,
    },
    {
      action: "edit",
      label: "Edit",
      iconPaths: editIconPaths,
      disabled: !canEditContact(directory, person),
    },
    ...(person.self
      ? []
      : ([
          {
            action: "delete",
            label: "Delete",
            iconPaths: trashIconPaths,
            disabled: !canDeleteContact(directory, person),
            destructive: true,
          },
        ] as const)),
  ] as const;
  return contactActionMenu.view(
    {
      model: directory.actions,
      rowKey: person.id,
      label: `Actions for ${displayName(person)}`,
      items,
      toParentMessage: toContactActionMessage,
    },
    h,
  );
};

const listView = (
  directory: Directory,
  section: ContactKind,
  feedback: readonly Html[],
  h: HtmlBuilder<DirectoryMessage>,
) => {
  const label = sectionLabels[section];
  const labelLower = label.toLowerCase();
  const records = directoryContacts(directory, section);
  return h.section(
    [
      h.Class("workspace-list people-list"),
      h.AriaLabel(label),
      h.Inert(!isDirectoryListVisible(directory) || directory.edit !== null),
      h.Tabindex(-1),
      h.OnUnmount(Message.UnmountedDirectory()),
    ],
    [
      h.div(
        [h.Class("workspace-results")],
        [
          ...feedback,
          collection(
            {
              layout: "list",
              rows: records,
              key: ({ id }) => id,
              row: (person) => personRow(person, directory, h),
              action: (person) => personActions(person, directory, h),
              empty:
                directory.records && !directory.listFailed
                  ? empty(
                      {
                        title: `No ${labelLower} yet.`,
                        icon: outlineIcon(h, peopleIconPaths),
                      },
                      h,
                    )
                  : undefined,
            },
            h,
          ),
        ],
      ),
    ],
  );
};

const addressList = (
  h: HtmlBuilder<DirectoryMessage>,
  heading: string,
  addresses: readonly string[],
) =>
  addresses.length
    ? [
        h.section(
          [h.Class("people-addresses")],
          [
            h.h3([], [heading]),
            h.ul(
              [],
              addresses.map((address) => h.li([h.Key(address)], [address])),
            ),
          ],
        ),
      ]
    : [];

const contactActions = (
  person: Person,
  directory: Directory,
  h: HtmlBuilder<DirectoryMessage>,
) => [
  button(
    {
      variant: "ghost",
      size: "icon-sm",
      ariaLabel: "Edit contact",
      attributes: [h.Id(detailEditButtonId), h.Title("Edit contact")],
      disabled: !canEditContact(directory, person),
      onClick: Message.EditedRecord(),
      children: [outlineIcon(h, editIconPaths)],
    },
    h,
  ),
  ...(person.self
    ? []
    : [
        button(
          {
            variant: "ghost",
            size: "icon-sm",
            ariaLabel: "Delete contact",
            attributes: [h.Title("Delete contact")],
            disabled: !canDeleteContact(directory, person),
            onClick: Message.RequestedDelete(),
            children: [outlineIcon(h, trashIconPaths)],
          },
          h,
        ),
      ]),
];

const detailView = (
  selected: string,
  person: Person | undefined,
  directory: Directory,
  feedback: readonly Html[],
  isOwner: boolean,
  split: boolean,
  h: HtmlBuilder<DirectoryMessage>,
  navigation?: () => readonly Html[],
  related?: ItemDetailInputs["related"],
) => {
  const { records, editRequest, editError } = directory;
  const edit = directory.edit?.id === selected ? directory.edit : null;
  const content = person
    ? [
        ...(editError ? [h.p([h.Role("alert")], [editError])] : []),
        edit
          ? editForm(
              h,
              edit,
              editRequest !== null,
              displayName(person),
              isOwner,
            )
          : profileHeader(
              h,
              displayName(person),
              profileAvatar(h, person, primaryEmail(person), {
                size: "lg",
                imageMounted: Message.Mounted(),
              }),
              split
                ? h.empty
                : h.div(
                    [h.Class("people-detail-actions")],
                    contactActions(person, directory, h),
                  ),
              person.self && person.name
                ? "Your profile"
                : person.kind === "company"
                  ? "Company"
                  : undefined,
            ),
        ...addressList(h, "Account addresses", person.managedAddresses),
        ...(edit ? [] : addressList(h, "Email addresses", person.addresses)),
        ...(edit || person.kind !== "company"
          ? []
          : addressList(h, "Website domains", person.domains ?? [])),
      ]
    : records && !directory.listRequest && !directory.listFailed
      ? [h.p([], ["Contact not found."])]
      : [];
  return itemDetail(
    {
      id: selected,
      kind: "contact",
      header:
        navigation &&
        screenHeader({ pane: "detail", navigation: navigation() }, h),
      body: {
        sections: [
          h.div([h.Class("people-detail-content")], [...feedback, ...content]),
        ],
        related: person && !person.self && !edit ? (related ?? null) : null,
      },
    },
    h,
  );
};

export const scopedDetail = Submodel.defineView<
  Directory,
  DirectoryMessage,
  {
    person: Person;
    isOwner: boolean;
    navigation?: () => readonly Html[];
    related: ItemDetailInputs["related"];
  }
>((directory, { person, isOwner, navigation, related }, h) =>
  detailView(
    person.id,
    person,
    directory,
    [],
    isOwner,
    false,
    h,
    navigation,
    related,
  ),
);

export const view = Submodel.defineView<
  Directory,
  DirectoryMessage,
  ScreenSwitcherInputs & {
    section: ContactKind;
    isOwner: boolean;
    related: ItemDetailInputs["related"];
  }
>((directory, { section, screenSwitcher, isOwner, related }, h) => {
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
    h,
  );
  const toFolderSheetMessage = (message: typeof Dialog.Message.Type) =>
    Message.GotFolderSheetMessage({ message });
  return workspace(
    {
      className: "people-workspace",
      layout: split ? "split" : "stacked",
      attributes: [h.Key("people-workspace"), h.OnMount(WatchWorkspaceWidth())],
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
            h.div(
              [h.Class("workspace-drawer-trigger")],
              [
                button(
                  {
                    variant: "ghost",
                    size: "icon-sm",
                    ariaLabel: "Contact folders",
                    attributes: [
                      h.Id(drawerTriggerId),
                      h.AriaExpanded(folderSheet.isOpen),
                    ],
                    dialogId: folderSheet.id,
                    onClick: toFolderSheetMessage(
                      Dialog.Message.RequestedOpen(),
                    ),
                    children: [outlineIcon(h, ["M4 6h16M4 12h16M4 18h16"])],
                  },
                  h,
                ),
              ],
            ),
          ],
          endControls: [
            workspaceLayoutButton(
              layout,
              Message.ToggledDirectorySplitView(),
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
              endControls:
                person && directory.edit?.id !== selected
                  ? contactActions(person, directory, h)
                  : [],
            },
            h,
          )
        : h.empty,
      sidebar: {
        switcher: screenSwitcher,
        content: directoryNavigation(currentSection, h),
      },
      list: listView(directory, currentSection, listVisible ? feedback : [], h),
      ...(selected
        ? {
            detail: detailView(
              selected,
              person,
              directory,
              listVisible ? [] : feedback,
              isOwner,
              split,
              h,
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
});
