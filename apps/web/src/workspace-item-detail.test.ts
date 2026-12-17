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

it("keeps relationship navigation in the pane and opens the original task explicitly", () => {
  const { title, detail } = pane(
    model,
    true,
    send,
    inertHtml,
    undefined,
    searchSelectionHash,
  );
  expect(title).toBe(item.title);
  const html = JSON.stringify(detail);
  expect(html).toContain("Task details");
  expect(html).toContain(model.detail.description);
  expect(html).toContain(taskPath(item.id));
  for (const ref of [
    related,
    { workspaceId, id: tag.id },
    prerequisite,
    dependent,
  ])
    expect(html).toContain(searchSelectionHash(ref));
});

it("retains direct relationship links on the standalone screen", () => {
  const html = JSON.stringify(view(model, null, true, send, inertHtml));
  expect(html).toContain(workspaceItemPath(related.workspaceId, related.id));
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
