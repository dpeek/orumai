import type { R2Bucket } from "@cloudflare/workers-types";
import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { createDocument } from "./files-store.ts";
import { setItemRelation } from "./item-relations-store.ts";
import { planningContext } from "./planning-context.ts";
import { createTaskProject } from "./task-projects-store.ts";
import { createTask } from "./tasks-store.ts";
import { setupWorker } from "./worker-test-fixture.ts";

it("plans with project tasks and excerpts of directly linked documents, rechecking links after storage reads", async () => {
  using sqlite = new Database(":memory:");
  const {
    env: { DB: db },
  } = await setupWorker(sqlite);
  const projectId = crypto.randomUUID();
  const other = crypto.randomUUID();
  const linkedTaskIds: string[] = [];
  const objects = new Map<string, Uint8Array>();
  let unlink: (() => Promise<unknown>) | undefined;
  const bucket = {
    put: async (key: string, value: Uint8Array) => {
      objects.set(key, value);
      return {};
    },
    get: async (key: string) => {
      await unlink?.();
      return new Response(objects.get(key)?.slice());
    },
  } as unknown as R2Bucket;
  for (const id of [projectId, other]) {
    await createTaskProject(
      db,
      "owner",
      {
        id,
        name: "Project",
        baseBranch: "main",
        repositoryUrl: "https://github.com/org/project",
      },
      1,
    );
    const taskId = crypto.randomUUID();
    linkedTaskIds.push(taskId);
    await createTask(
      db,
      { accountId: "owner", kind: "owner" },
      { id: taskId, projectId: id, title: id },
      2,
    );
  }
  async function document(project: string, title: string) {
    const id = crypto.randomUUID();
    await createDocument(
      db,
      bucket,
      "owner",
      { id, title, markdown: title.repeat(1000) },
      3,
    );
    expect(await setItemRelation(db, "owner", project, id, true)).toBe(true);
    return id;
  }
  const id = await document(projectId, "Plan");
  await document(other, "Private");
  await document(linkedTaskIds[0]!, "Indirect");
  const context = () =>
    planningContext(db, bucket, "owner", projectId, linkedTaskIds);
  expect(await context()).toEqual({
    tasks: [
      {
        id: linkedTaskIds[0],
        title: projectId,
        revision: expect.any(String),
        status: "not-started",
      },
    ],
    documents: [{ id, title: "Plan", excerpt: "Plan".repeat(750) }],
  });
  unlink = () => setItemRelation(db, "owner", projectId, id, false);
  expect((await context()).documents).toEqual([]);
  expect(await planningContext(db, bucket, "other", projectId)).toEqual({
    tasks: [],
    documents: [],
  });
});
