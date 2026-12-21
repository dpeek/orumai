import { expect, it } from "@effect/vitest";
import { html as inertHtml } from "./route-view-test-support.ts";
import { vi } from "vitest";
import {
  searchSelectionHash,
  searchSelectionHref,
} from "./collection-location.ts";
import { workspaceItemPath } from "./search-contract.ts";
import { taskPath } from "./tasks-contract.ts";
import {
  Message,
  pane,
  update,
  view,
  waiting,
} from "./workspace-item-detail.ts";

vi.mock("@orumai/ui", async (original) => {
  const { testDetailToolbar } = await import("./route-view-test-support.ts");
  return testDetailToolbar(await original<typeof import("@orumai/ui")>());
});

vi.mock(
  import.meta.resolve("@stylexjs/stylex", import.meta.resolve("@orumai/ui")),
  () => ({
    create: (styles: unknown) => styles,
    defineVars: (tokens: unknown) => tokens,
    createTheme: () => ({}),
    defineMarker: () => ({}),
    defaultMarker: () => ({}),
    keyframes: () => "pulse",
    props: () => ({ className: "test" }),
    when: { ancestor: (selector: string) => selector },
  }),
);

const workspaceId = crypto.randomUUID();
const task = (title: string) => ({
  workspaceId,
  workspaceName: "Studio",
  id: crypto.randomUUID(),
  kind: "task" as const,
  title,
  timestamp: 1,
});
const item = task("Ship");
const related = { ...task("Review"), workspaceId: crypto.randomUUID() };
const tag = { id: crypto.randomUUID(), name: "Launch" };
const prerequisite = task("Approve");
const dependent = task("Follow up");
const initial = waiting("owner", { workspaceId, id: item.id });
const model = {
  ...initial,
  detail: {
    item,
    initial: true,
    description: "Release the update",
    url: null,
    related: [related],
    tags: [tag],
    dependsOn: [prerequisite],
    blocks: [dependent],
  },
};
const send = vi.fn<(message: typeof Message.Type) => never>();

it("shows the dependency field beside the task details and retains tag navigation", () => {
  const detail = pane(
    model,
    true,
    send,
    inertHtml,
    inertHtml.span.children("Dependency field"),
    searchSelectionHash,
  );
  expect(JSON.stringify(detail)).toContain(item.title);
  const html = JSON.stringify(detail);
  expect(html).toContain("Task details");
  expect(html).toContain(model.detail.description);
  expect(html).toContain(taskPath(item.id));
  expect(html).toContain("Dependency field");
  expect(html).toContain(searchSelectionHash({ workspaceId, id: tag.id }));
  for (const ref of [related, prerequisite, dependent])
    expect(html).not.toContain(searchSelectionHash(ref));
});

it("shows the same field in standalone fallback details", () => {
  const html = JSON.stringify(
    view(
      model,
      null,
      true,
      send,
      inertHtml,
      inertHtml.span.children("Dependency field"),
    ),
  );
  expect(html).toContain("Dependency field");
  expect(html).not.toContain(
    workspaceItemPath(related.workspaceId, related.id),
  );
  expect(html).toContain(taskPath(item.id));
});

it("shows the item loading state before the detail arrives", () => {
  const detail = pane(
    { ...initial, request: "loading" },
    true,
    send,
    inertHtml,
  );
  expect(JSON.stringify(detail)).toContain("Loading workspace item…");
});

it("keeps fallback project files scoped to their source and current results", () => {
  const file = {
    ...related,
    id: crypto.randomUUID(),
    kind: "file" as const,
    title: "Guide",
  };
  const other = { ...file, workspaceId };
  const project = {
    ...model,
    detail: {
      ...model.detail,
      initial: false,
      item: { ...item, kind: "project" as const },
      related: [file, other, related],
    },
  };
  const href = searchSelectionHref("/app?collection=projects");
  const html = JSON.stringify(
    pane(project, true, send, inertHtml, undefined, href),
  );
  expect(html).toContain('"aria-label":"Files"');
  expect(html).toContain(href(file));
  expect(html).toContain(href(other));
  expect(html).not.toContain(href(related));
  expect(html).not.toContain("Link file");
  const empty = { ...project, detail: { ...project.detail, related: [] } };
  expect(JSON.stringify(pane(empty, true, send, inertHtml))).not.toContain(
    '"aria-label":"Files"',
  );
});

it("shows fallback tags for read-only records and gates editing and retry messages", () => {
  const source = {
    workspaceId,
    accessRevision: "a".repeat(32),
    initial: false,
  };
  const shared = {
    ...model,
    source,
    detail: { ...model.detail, initial: false, canEdit: false },
  };
  const remove = Message.Removed({
    kind: "tag",
    source: shared.item,
    target: { workspaceId, id: tag.id },
  });
  const readOnly = JSON.stringify(pane(shared, true, send, inertHtml));
  expect(readOnly).toContain(workspaceItemPath(workspaceId, tag.id));
  expect(readOnly).not.toContain("Remove Launch");
  expect(update(shared, remove).commands).toBeUndefined();

  const writable = { ...shared, detail: { ...shared.detail, canEdit: true } };
  expect(JSON.stringify(pane(writable, true, send, inertHtml))).toContain(
    "Remove Launch",
  );
  expect(update(writable, remove).commands).toHaveLength(1);

  const error = {
    ...initial,
    source,
    error: "This workspace item is unavailable.",
  };
  const failed = JSON.stringify(pane(error, true, send, inertHtml));
  expect(failed).toContain('"role":"alert"');
  expect(failed).toContain("Try again");
  expect(update(error, Message.Retry()).commands).toHaveLength(1);
});
