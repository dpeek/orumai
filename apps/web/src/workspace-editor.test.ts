import { afterEach, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { vi } from "vitest";
import * as Files from "./files.ts";
import {
  type ItemIndex,
  type ItemSource,
  itemCursor,
  itemsAccessHeader,
} from "./item-sync-contract.ts";
import * as Related from "./related-items.ts";
import * as Dependencies from "./task-dependencies.ts";
import * as Tasks from "./tasks.ts";
import { tasksAccountHeader, taskApi } from "./tasks-contract.ts";
import * as Editor from "./workspace-editor.ts";
import { workspaceIdHeader } from "./workspaces-contract.ts";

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
afterEach(() => vi.unstubAllGlobals());

const id = crypto.randomUUID();
const fileId = crypto.randomUUID();
const revision = crypto.randomUUID();
const session = { id: crypto.randomUUID(), accountId: "member" };
const source: ItemSource = {
  workspaceId: crypto.randomUUID(),
  initial: false,
  writable: true,
  accessRevision: "a".repeat(32),
};
const other = { ...source, workspaceId: crypto.randomUUID() };
const snapshot = (scope: ItemSource, title: string): ItemIndex => ({
  source: scope,
  version: 1,
  tasksVersion: 1,
  filesVersion: 1,
  projectsComplete: true,
  relations: [],
  items: [
    {
      id,
      title,
      updatedAt: 1,
      tagIds: [],
      kind: "task",
      task: {
        revision,
        description: "",
        status: "not-started",
        createdAt: 1,
        author: "owner",
        assignee: "owner",
        priority: null,
        dueOn: null,
        latestRun: null,
      },
    },
    {
      id: fileId,
      title,
      updatedAt: 1,
      tagIds: [],
      kind: "file",
      file: {
        revision,
        createdAt: 1,
        mediaType: "text/markdown",
        size: 12,
        previewType: null,
        authored: true,
      },
    },
  ],
});
const index = snapshot(source, "Team");

it("keeps drafts and document caches separate for identical ids and revisions", async () => {
  const first = Editor.receive(Editor.init(session, source), index).model;
  const second = Editor.receive(
    Editor.init(session, other),
    snapshot(other, "Client"),
  ).model;
  expect(Editor.receive(second, index).model).toBe(second);
  expect(
    Editor.receive(
      first,
      snapshot({ ...source, accessRevision: "b".repeat(32) }, "Changed"),
    ).model,
  ).toBe(first);
  expect(first.files.index?.files[0]?.name).toBe("Team");
  expect(second.files.index?.files[0]?.name).toBe("Client");
  expect(Files.fileCacheScope(first.files.session!)).not.toBe(
    Files.fileCacheScope(second.files.session!),
  );
  const selected = Editor.update(
    first,
    Editor.task(Tasks.Message.OpenedDetail({ id })),
    index,
  ).model;
  const editing = Editor.update(
    selected,
    Editor.task(
      Tasks.Message.EditedText({ id, field: "title", value: "Team edit" }),
    ),
    index,
  ).model;
  const left = Editor.update(
    editing,
    Editor.task(Tasks.Message.LeftDetail()),
    index,
  );
  expect(left.model.tasks.edits[id]?.flight?.patch.title).toBe("Team edit");
  expect(second.tasks.edits[id]).toBeUndefined();
  const send = vi.fn(async () => new Response(null, { status: 412 }));
  vi.stubGlobal("fetch", send);
  await Effect.runPromise(left.commands![0]!.effect);
  expect(send).toHaveBeenCalledWith(
    taskApi(id),
    expect.objectContaining({
      method: "PUT",
      headers: expect.objectContaining({
        [tasksAccountHeader]: session.accountId,
        [workspaceIdHeader]: source.workspaceId,
        [itemsAccessHeader]: itemCursor(source, 0),
      }),
    }),
  );
});

it("keeps both ends of a link and a prerequisite in the selected workspace", async () => {
  const send = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", send);
  vi.stubGlobal("document", { activeElement: null });
  const target = {
    id: crypto.randomUUID(),
    kind: "task" as const,
    title: "Other",
  };
  const related = Related.update(
    {
      ...Related.init(session.accountId, id, source),
      items: [target],
      indexed: true,
    },
    Related.Message.Unlink({ id: target.id }),
  );
  const dependency = Dependencies.update(
    Dependencies.update(
      Dependencies.init(session.accountId, id, source),
      Dependencies.Message.Open({ id }),
    ).model,
    Dependencies.Message.Remove({ id, otherId: target.id }),
  );
  await Effect.runPromise(related.commands![0]!.effect);
  await Effect.runPromise(dependency.commands![0]!.effect);
  const ws = source.workspaceId;
  for (const path of [
    `/api/workspace-items/${ws}/${id}/related/${ws}/${target.id}`,
    `/api/workspace-items/${ws}/${id}/dependency/${ws}/${target.id}`,
  ])
    expect(send).toHaveBeenCalledWith(
      path,
      expect.objectContaining({
        method: "DELETE",
        headers: expect.objectContaining({
          [itemsAccessHeader]: itemCursor(source, 0),
        }),
      }),
    );
});
