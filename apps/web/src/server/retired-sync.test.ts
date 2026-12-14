import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { password, setupWorker } from "./worker-test-fixture.ts";
import worker from "./worker.ts";

it("retires probes and subscriptions without opening storage or disclosing an account", async () => {
  using db = new Database(":memory:");
  const { request, signIn, cookies, origin, env } = await setupWorker(db);
  const cookie = cookies(await signIn(password));
  const getByName = vi.fn(() => {
    throw new Error("Retired replica");
  });
  Object.assign(env, {
    SAVED_LINKS: { getByName },
    FILES_INDEX: { getByName },
    TASKS_REPLICA: { getByName },
  });
  const requests: RequestInit[] = [
    { method: "HEAD" },
    { method: "HEAD", headers: { cookie } },
    { headers: { cookie, origin, upgrade: "websocket" } },
  ];
  for (const kind of ["links", "files", "tasks"]) {
    for (const account of ["owner", "other"]) {
      const url = `/api/${kind}/sync/${account}`;
      for (const options of requests) {
        const response = await request(url, options);
        expect(response.status).toBe(410);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(await response.text()).toBe("");
      }
    }
  }
  db.exec(`
    INSERT INTO task_changes VALUES ('owner',3,1);
    INSERT INTO file_changes VALUES ('owner',4,2);
    INSERT INTO link_changes(owner_id,link_id) VALUES ('owner','old-key');
  `);
  await worker.scheduled({ scheduledTime: 60_000 }, env);
  expect(getByName).not.toHaveBeenCalled();
  expect(
    db.query("SELECT version, projected_version FROM task_changes").values(),
  ).toEqual([[3, 1]]);
  expect(
    db.query("SELECT version, projected_version FROM file_changes").values(),
  ).toEqual([[4, 2]]);
  expect(db.query("SELECT count(*) FROM link_changes").values()).toEqual([[1]]);
});
