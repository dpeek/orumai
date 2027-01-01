import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { password, setupWorker } from "./worker-test-fixture.ts";
import worker from "./worker.ts";

it("returns 410 for old sync requests and leaves live counters intact without replica bindings", async () => {
  using db = new Database(":memory:");
  const { request, signIn, cookies, origin, env } = await setupWorker(db);
  const cookie = cookies(await signIn(password));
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
    INSERT INTO task_changes (account_id, version) VALUES ('owner',3);
    INSERT INTO file_changes (account_id, version) VALUES ('owner',4);
  `);
  await worker.scheduled({ scheduledTime: 60_000 }, env);
  expect(
    db.query("SELECT account_id, version FROM task_changes").all(),
  ).toEqual([{ account_id: "owner", version: 3 }]);
  expect(
    db.query("SELECT account_id, version FROM file_changes").all(),
  ).toEqual([{ account_id: "owner", version: 4 }]);
});
