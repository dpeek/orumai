import { expect, it } from "@effect/vitest";
import { calendarEventPath } from "./calendar-contract.ts";
import { chatConversationPath } from "./chat-route.ts";
import {
  collectionHref,
  collectionReturnFor,
  fileSelectionHash,
  searchSelectionFor,
  searchSelectionHash,
  taskSelectionHash,
} from "./collection-location.ts";
import {
  FileSelection,
  fileCategoryHref,
  fileSelectionHref,
} from "./files-route.ts";
import { savedViewPath, workspaceViewPath } from "./saved-views-contract.ts";
import { mailMessageLink } from "./inbox-contract.ts";
import { legacyWorkspaceRedirect, userSettingsPath } from "./settings-route.ts";
import {
  sameSearchList,
  sameTaskList,
  sameWorkspaceRoute,
  sameFileList,
  searchCollectionFor,
  workspaceRouteFor,
} from "./workspace-route.ts";

const item = "522f353b-1de7-4595-8b40-11a8d7f66230";
const otherItem = "522f353b-1de7-4595-8b40-11a8d7f66231";
const channel = "96fb9f0001ac472581b1ff5867554232";
const mailKey = `0-8199999999990-${item}`;
const received = `${mailKey}.eml`;
const routeFor = (href: string) => {
  const url = new URL(href, "https://orumai.app");
  return workspaceRouteFor(url.pathname, url.hash.slice(1), url.search);
};
const route = (href: string) => {
  const result = routeFor(href);
  if (!result) throw new Error(`Unknown workspace route ${href}`);
  return result;
};

it("parses canonical workspace direct links with feature selections", () => {
  expect(route("/app/").page).toBe("search");
  expect(route("/app/links").page).toBe("links");
  expect(route("/app/components").page).toBe("components");
  expect(route("/app/components/?review=checkbox").page).toBe("components");
  expect(route("/app/chat").chatRoute).toEqual({ id: null });
  expect(route(`/app/chat/${channel}`).chatRoute).toEqual({ id: channel });
  for (const id of [item, "new"]) {
    expect(chatConversationPath(id)).toBe(`/app/chat/${id}`);
    expect(route(chatConversationPath(id) + "/").chatRoute).toEqual({ id });
  }
  expect(routeFor("/app/chat/invalid")).toBeNull();
  expect(route("/app/vault").page).toBe("vault");
  expect(route("/app/calendar")).toMatchObject({
    page: "calendar",
    calendarRoute: {},
  });
  expect(route("/app/tasks/all")).toMatchObject({
    page: "tasks",
    taskRoute: { id: null, list: "all" },
  });
  expect(route(`/app/tasks/${item}`).taskRoute).toEqual({
    id: item,
    list: null,
  });
  expect(route(`/app/files/${item}`)).toMatchObject({
    page: "files",
    fileRoute: { id: item, category: "all" },
  });
  expect(route("/app/contacts/companies")).toMatchObject({
    page: "contacts",
    peopleRoute: { id: null, section: "company" },
  });
  expect(route(`/app/contacts/${item}`).peopleRoute).toEqual({
    id: item,
    section: "person",
  });
  expect(route("/app/mail").mailRoute).toEqual({ folder: "inbox", id: null });
  expect(route("/app/settings/workspaces/")).toMatchObject({
    page: "settings",
    settingsSection: "workspaces",
    workspaceSettingsRoute: { kind: "overview" },
  });
  expect(route(`/app/settings/workspaces/${item}/`)).toMatchObject({
    page: "settings",
    settingsSection: "workspaces",
    workspaceSettingsRoute: { kind: "detail", id: item },
  });
  expect(route("/app/settings/clients")).toMatchObject({
    page: "settings",
    settingsSection: "clients",
  });
  expect(route("/app/settings/users/")).toMatchObject({
    page: "settings",
    settingsSection: "users",
    settingsUserId: null,
  });
  for (const id of ["owner", item, "legacy+account"]) {
    expect(route(userSettingsPath(id) + "/")).toMatchObject({
      page: "settings",
      settingsSection: "users",
      settingsUserId: id,
    });
  }
});

it("keeps the Files category on list and detail routes", () => {
  expect(route("/app/files").fileRoute).toEqual({ id: null, category: "all" });
  for (const category of ["image", "document"] as const) {
    const list = `/app/files/${category}s`;
    expect(route(`${list}/`).fileRoute).toEqual({ id: null, category });
    expect(route(`${list}/${item}`).fileRoute).toEqual({ id: item, category });
    expect(routeFor(`${list}/invalid`)).toBeNull();
  }
});

it("scopes message focus to the Mail route", () => {
  expect(route(mailMessageLink(received))).toMatchObject({
    page: "mail",
    mailRoute: { folder: "all", id: received, focusMessage: true },
  });
  expect(
    route(
      mailMessageLink(received).replace(
        "#message",
        "?mailbox=personal#message",
      ),
    ).mailRoute,
  ).toEqual({
    folder: "all",
    id: received,
    focusMessage: true,
    mailboxId: "personal",
  });
  expect(route(`/app/mail/${mailKey}#message`).mailRoute).toEqual({
    folder: "inbox",
    id: received,
  });
});

it("distinguishes selections and ignores URL parts outside workspace routing", () => {
  const account = route("/app/settings");
  const model = { ...account, pending: true };
  expect(sameWorkspaceRoute(route("/app/settings/#cli-access"), model)).toBe(
    true,
  );
  expect(
    sameWorkspaceRoute(route("/app/mail?mailbox=test"), route("/app/mail")),
  ).toBe(false);
  for (const [from, to] of [
    ["/app", "/app/mail"],
    ["/app/chat", `/app/chat/${channel}`],
    ["/app/calendar", `/app/calendar/event/${item}`],
    ["/app/tasks", "/app/tasks/all"],
    ["/app/tasks", `/app/tasks/${item}`],
    ["/app/files", `/app/files/${item}`],
    ["/app/contacts", "/app/contacts/companies"],
    ["/app/contacts", `/app/contacts/${item}`],
    ["/app/mail", "/app/mail/sent"],
    ["/app/mail", `/app/mail/${mailKey}`],
    [
      mailMessageLink(received),
      mailMessageLink(received).replace("#message", ""),
    ],
    ["/app/settings", "/app/settings/clients"],
    ["/app/settings/workspaces", `/app/settings/workspaces/${item}`],
    [
      `/app/settings/workspaces/${item}`,
      `/app/settings/workspaces/${otherItem}`,
    ],
    ["/app/settings/users", userSettingsPath("owner")],
    [userSettingsPath("owner"), userSettingsPath(item)],
  ] as const) {
    expect(sameWorkspaceRoute(route(from), route(to)), `${from} → ${to}`).toBe(
      false,
    );
  }
});

it("resolves saved Calendar event and occurrence URLs through the workspace route", () => {
  const occurrence = "2026-12-19T09:00:00Z";
  expect(route(calendarEventPath(item)).calendarRoute).toEqual({
    eventId: item,
  });
  expect(
    route(`${calendarEventPath(item, occurrence)}/`).calendarRoute,
  ).toEqual({
    eventId: item,
    occurrence,
  });
  expect(routeFor(`${calendarEventPath(item)}/invalid`)).toBeNull();
  expect(routeFor(`${calendarEventPath(item)}//${occurrence}`)).toBeNull();
});

it("leaves recovery, connection, and retired root links outside workspace routing", () => {
  for (const path of [
    "/",
    "/#cli-access",
    "/forgot-password",
    "/connect/cli",
    "/connect/extension",
    "/connect/mcp",
    "/connect/bitwarden",
    `/app/mail/all/${received}#message`,
    "/app/chat/invalid",
    "/app/calendar/default",
    `/app/calendar/${item}`,
    "/app/settings/unknown",
    "/app/settings/teams/invalid",
    "/app/settings/users/owner/extra",
    "/app/settings/users/%",
  ]) {
    expect(routeFor(path)).toBeNull();
  }
  expect(route("/app/settings#cli-access").settingsSection).toBe("account");
});

it("keeps a stable view ID across saved file list and detail routes", () => {
  const path = `/app/views/${item}`;
  expect(route(path).savedRoute).toEqual({ id: item, fileId: null });
  expect(route(`${path}/${otherItem}/`).savedRoute).toEqual({
    id: item,
    fileId: otherItem,
  });
  expect(sameWorkspaceRoute(route(path), route("/app"))).toBe(false);
  expect(routeFor(`${path}/invalid`)).toBeNull();
  expect(routeFor(`${path}/${otherItem}/more`)).toBeNull();
  expect(routeFor("/app/views/invalid")).toBeNull();
});

it("opens tag and link details with strict, distinct item routes", () => {
  expect(route(`/app/tags/${item}`)).toMatchObject({
    page: "search",
    itemRoute: { kind: "tag", id: item },
  });
  expect(route(`/app/links/${item}/`)).toMatchObject({
    page: "links",
    itemRoute: { kind: "link", id: item },
  });
  expect(route("/app/links").itemRoute).toBeNull();
  for (const slug of ["links", "tags"]) {
    expect(routeFor(`/app/${slug}/invalid`)).toBeNull();
    expect(routeFor(`/app/${slug}/${item}/extra`)).toBeNull();
  }
});

it("redirects legacy Teams list and detail bookmarks to the same Settings selection", () => {
  for (const suffix of ["/", `/${item}/`]) {
    const legacy = `/app/settings/teams${suffix}`;
    const canonical = `/app/settings/workspaces${suffix.slice(0, -1)}`;
    expect(legacyWorkspaceRedirect(legacy)).toBe(canonical);
    expect(legacyWorkspaceRedirect(canonical)).toBeNull();
    expect(sameWorkspaceRoute(route(legacy), route(canonical))).toBe(true);
  }
});

it("keeps My tasks and All tasks in the task workspace when other sources arrive", () => {
  const sources = [
    { workspaceId: item, accessRevision: "a".repeat(32), initial: true },
    { workspaceId: otherItem, accessRevision: "b".repeat(32), initial: false },
  ];
  for (const path of ["/app/tasks", "/app/tasks/all"]) {
    expect(searchCollectionFor(route(path), null)).toBeNull();
    expect(searchCollectionFor(route(path), sources)).toBeNull();
  }
  expect(searchCollectionFor(route("/app/files"), sources)).toBe("files");
  expect(searchCollectionFor(route("/app/links"), sources)).toBe("links");
  expect(searchCollectionFor(route("/app/links"), null, [otherItem])).toBe(
    "links",
  );
  expect(searchCollectionFor(route("/app/files"), null, [otherItem])).toBe(
    "files",
  );
  expect(
    searchCollectionFor(route("/app/files/images"), null, [otherItem]),
  ).toBeNull();
  expect(collectionReturnFor("/app/files/documents")).toBe(
    "/app/files/documents",
  );
});

const location = {
  filters: {
    type: "tasks",
    query: "Shared title",
    tagIds: [],
    workspaceIds: [item, otherItem],
  },
  view: {
    layout: "table",
    grouped: false,
    sort: "workspace",
    hiddenColumns: ["date"],
  },
  offset: 50,
} as const;

it("keeps collection filters in the URL and scopes canonical records independently", () => {
  const filtered = collectionHref("/app/tasks?existing=1", location);
  expect(route(filtered)).toMatchObject({ collectionLocation: location });
  expect(searchCollectionFor(route(filtered), null)).toBe("tasks");
  expect(route("/app/tasks").collectionLocation).toBeNull();
  expect(sameWorkspaceRoute(route(filtered), route("/app/tasks"))).toBe(false);
  expect(collectionReturnFor(filtered)).toBe(filtered);
  expect(collectionReturnFor("//example.test/app/tasks")).toBeNull();
  expect(collectionReturnFor("/app/settings")).toBeNull();
  expect(route(`/app/workspace-items/${item}/${otherItem}`).scopedItem).toEqual(
    { workspaceId: item, id: otherItem },
  );
  expect(route(workspaceViewPath(item, otherItem)).savedRoute).toEqual({
    workspaceId: item,
    id: otherItem,
    fileId: null,
  });
  expect(route(`/app/views/${otherItem}`).savedRoute).toEqual({
    id: otherItem,
    fileId: null,
  });
  expect(routeFor(`/app/workspace-views/invalid/${otherItem}`)).toBeNull();
});

const selection = { workspaceId: item, id: otherItem };
const itemHash = searchSelectionHash(selection);
const mailHash = searchSelectionHash({ mailboxId: "shared", id: received });
const taskHash = taskSelectionHash(selection);

it("keeps a shared file on its category route and preserves direct file and All Files routes", () => {
  const hash = fileSelectionHash(selection);
  for (const path of ["/app/files/documents", "/app/files/images"]) {
    const list = route(path);
    const selected = route(path + hash);
    expect(selected).toEqual({ ...list, fileSelection: selection });
    expect(sameFileList(list, selected)).toBe(true);
    expect(sameFileList(route("/app/files"), selected)).toBe(false);
    expect(searchCollectionFor(selected, null)).toBeNull();
    expect(route(path + hash + "/extra").fileSelection).toBeNull();
    expect(route(path + itemHash).fileSelection).toBeNull();
    expect(route(`${path}/${item}` + hash).fileSelection).toBeNull();
  }
  expect(route("/app/files" + hash).fileSelection).toBeNull();
  expect(route(`/app/workspace-items/${item}/${otherItem}`).scopedItem).toEqual(
    selection,
  );
});

it("hands native file rows to the right detail with the same ID in two workspaces", () => {
  const personal = FileSelection.Personal({ id: otherItem });
  const shared = FileSelection.Workspace(selection);
  const category = "document";
  const list = route(fileCategoryHref(category));
  const personalRoute = route(fileSelectionHref(category, personal));
  expect(personalRoute.fileRoute).toEqual({ category, id: otherItem });
  expect(personalRoute.fileSelection).toBeNull();

  const sharedRoute = route(fileSelectionHref(category, shared));
  expect(sharedRoute.fileRoute).toEqual(list.fileRoute);
  expect(sharedRoute.fileSelection).toEqual(selection);
  expect(sameFileList(list, sharedRoute)).toBe(true);

  const saved = route(
    fileSelectionHref(category, personal, (id) => savedViewPath(item, id)),
  );
  expect(saved.savedRoute).toEqual({ id: item, fileId: otherItem });
  expect(routeFor(`${fileCategoryHref(category)}/not-a-file`)).toBeNull();
});

it("keeps scoped task selections on their native list and distinguishes identical IDs across workspaces", () => {
  expect(taskHash).toBe(`#task/${item}/${otherItem}`);
  for (const path of [
    "/app/tasks",
    "/app/tasks/all",
    `/app/tasks/views/${item}`,
  ]) {
    const list = route(path);
    const selected = route(path + taskHash);
    const other = route(
      path + taskSelectionHash({ ...selection, workspaceId: otherItem }),
    );
    expect(selected).toEqual({ ...list, taskSelection: selection });
    expect(searchCollectionFor(selected, null)).toBeNull();
    expect(sameWorkspaceRoute(list, selected)).toBe(false);
    expect(sameWorkspaceRoute(selected, other)).toBe(false);
    expect(sameTaskList(list, selected)).toBe(true);
    expect(sameTaskList(selected, other)).toBe(true);
    expect(
      route(collectionHref(path, location) + taskHash).taskSelection,
    ).toBeNull();
  }
  expect(
    sameTaskList(
      route("/app/tasks" + taskHash),
      route("/app/tasks/all" + taskHash),
    ),
  ).toBe(false);
});

it("ignores malformed and misplaced scoped task selections", () => {
  for (const hash of [
    `#task/${item}`,
    `#task/unknown/${otherItem}`,
    `#task/${item}/unknown`,
    `#task//${otherItem}`,
    taskHash + "/",
    taskHash + "/extra",
    itemHash,
    mailHash,
  ])
    expect(route("/app/tasks" + hash).taskSelection).toBeNull();
  for (const path of [
    "/app",
    "/app/files",
    "/app/links",
    "/app/tasks/complete",
    `/app/tasks/${item}`,
    `/app/tasks/views/${item}/${otherItem}`,
    `/app/tasks/projects/${item}`,
    `/app/tasks/projects/${item}/${otherItem}`,
    `/app/workspace-items/${item}/${otherItem}`,
  ])
    expect(route(path + taskHash)).toEqual(route(path));
});

it("keeps the search list and query when selecting scoped items and mail", () => {
  expect(itemHash).toBe(`#item/${item}/${otherItem}`);
  expect(mailHash).toBe(`#mail/shared/${received}`);
  for (const path of [
    "/app",
    `/app/views/${item}`,
    `/app/personal-views/${item}`,
    workspaceViewPath(item, otherItem),
  ]) {
    const list = route(path);
    const selected = route(path + itemHash);
    const mail = route(path + mailHash);
    expect(selected.searchSelection).toEqual(selection);
    expect(mail.searchSelection).toEqual({ mailboxId: "shared", id: received });
    expect(sameWorkspaceRoute(list, selected)).toBe(false);
    expect(sameWorkspaceRoute(selected, mail)).toBe(false);
    expect(sameSearchList(list, selected)).toBe(true);
    expect(sameSearchList(selected, mail)).toBe(true);
    const filtered = route(collectionHref(path + itemHash, location));
    expect(filtered).toMatchObject({
      collectionLocation: location,
      searchSelection: selection,
    });
    expect(sameSearchList(filtered, selected)).toBe(false);
  }
  expect(sameSearchList(route("/app"), route(`/app/views/${item}`))).toBe(
    false,
  );
  expect(
    sameWorkspaceRoute(
      route("/app" + itemHash),
      route(`/app#item/${otherItem}/${otherItem}`),
    ),
  ).toBe(false);
  expect(
    sameWorkspaceRoute(
      route("/app" + mailHash),
      route(`/app#mail/personal/${received}`),
    ),
  ).toBe(false);
  expect(searchSelectionFor(`mail/personal/${mailKey}`)).toEqual({
    mailboxId: "personal",
    id: mailKey,
  });
});

it("ignores malformed search selections and extra segments", () => {
  for (const fragment of [
    undefined,
    `other/${item}/${otherItem}`,
    `item/unknown/${otherItem}`,
    `item/${item}/${received}`,
    `item/${item}/${otherItem}/`,
    `mail//${received}`,
    `mail/a%2Fb/${received}`,
    `mail/shared/${otherItem}`,
    `mail/shared/${received}/extra`,
  ])
    expect(searchSelectionFor(fragment)).toBeNull();
});

it("allows only item selections in explicit feature collections", () => {
  for (const path of [
    "/app/files",
    "/app/links",
    "/app/tasks",
    "/app/tasks/all",
  ]) {
    expect(route(path + itemHash).searchSelection).toBeNull();
    const filtered = collectionHref(path, location);
    expect(route(filtered + itemHash).searchSelection).toEqual(selection);
    expect(route(filtered + mailHash).searchSelection).toBeNull();
  }
  for (const path of [
    "/app/mail",
    "/app/files/images",
    `/app/files/${item}`,
    `/app/tasks/${item}`,
    `/app/tasks/projects/${item}`,
    `/app/links/${item}`,
    `/app/tags/${item}`,
    `/app/views/${item}/${otherItem}`,
    `/app/workspace-items/${item}/${otherItem}`,
  ]) {
    const filtered = collectionHref(path, location);
    expect(route(filtered + itemHash).searchSelection).toBeNull();
    expect(route(filtered + mailHash).searchSelection).toBeNull();
  }
});
