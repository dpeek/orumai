import { expect, it } from "@effect/vitest";
import { inertHtml } from "foldkit/html";
import { vi } from "vitest";
import { searchSelectionHash } from "./collection-location.ts";
import { workspaceItemPath } from "./search-contract.ts";
import { taskPath } from "./tasks-contract.ts";
import { Message, pane, view, waiting } from "./workspace-item-detail.ts";

vi.mock("@orumai/ui", () => ({
  backIcon: vi.fn(),
  buttonClassName: () => "button",
  filesIconPaths: [],
  peopleIconPaths: [],
  linkIconPaths: [],
  outlineIcon: vi.fn(),
  squareChartGanttIconPaths: [],
  taskIconPaths: [],
  toolbar: vi.fn(),
}));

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
  const { title, detail } = pane(
    model,
    true,
    send,
    inertHtml,
    inertHtml.span([], ["Dependency field"]),
    searchSelectionHash,
  );
  expect(title).toBe(item.title);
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
      inertHtml.span([], ["Dependency field"]),
    ),
  );
  expect(html).toContain("Dependency field");
  expect(html).not.toContain(
    workspaceItemPath(related.workspaceId, related.id),
  );
  expect(html).toContain(taskPath(item.id));
});

it("shows the item loading state before the detail arrives", () => {
  const { title, detail } = pane(
    { ...initial, request: "loading" },
    true,
    send,
    inertHtml,
  );
  expect(title).toBe("Workspace item");
  expect(JSON.stringify(detail)).toContain("Loading workspace item…");
});
