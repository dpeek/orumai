import { expect, it } from "@effect/vitest";
import { collectionHref, collectionReturnFor } from "./collection-location.ts";
import { workspaceViewPath } from "./saved-views-contract.ts";
import { mailMessageLink } from "./inbox-contract.ts";
import { legacyWorkspaceRedirect, userSettingsPath } from "./settings-route.ts";
import { sameWorkspaceRoute, workspaceRouteFor } from "./workspace-route.ts";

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
  expect(route("/app/").page).toBe("home");
  expect(route("/app/links").page).toBe("links");
  expect(route("/app/components").page).toBe("components");
  expect(route("/app/components/?review=checkbox").page).toBe("components");
  expect(route("/app/chat").chatRoute).toEqual({ id: null });
  expect(route(`/app/chat/${channel}`).chatRoute).toEqual({ id: channel });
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
  expect(route(`/app/settings/workspaces/${item}/`)).toMatchObject({
    page: "settings",
    settingsSection: "workspaces",
    settingsWorkspaceId: item,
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

it("scopes Home selections and message focus to their respective pages", () => {
  for (const [source, id] of [
    ["tasks", item],
    ["documents", item],
    ["mail", received],
  ] as const) {
    expect(route(`/app#${source}/${id}`).homeSelection).toEqual({ source, id });
    expect(route(`/app/tasks#${source}/${id}`).homeSelection).toBeNull();
  }
  expect(route("/app#tasks/invalid").homeSelection).toBeNull();
  expect(route(mailMessageLink(received))).toMatchObject({
    page: "mail",
    mailRoute: { folder: "all", id: received, focusMessage: true },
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
  ).toBe(true);
  for (const [from, to] of [
    ["/app", "/app/mail"],
    [`/app#tasks/${item}`, `/app#tasks/${otherItem}`],
    [`/app#tasks/${item}`, `/app#documents/${item}`],
    [`/app#mail/${received}`, "/app"],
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
  expect(sameWorkspaceRoute(route(path), route("/app/search"))).toBe(false);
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

it("keeps collection filters in the URL and scopes canonical records independently", () => {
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
  const filtered = collectionHref("/app/tasks?existing=1", location);
  expect(route(filtered)).toMatchObject({ collectionLocation: location });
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
