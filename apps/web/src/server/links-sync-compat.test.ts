import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { password, setupWorker } from "./worker-test-fixture.ts";

// Keep the path used by tabs opened before Links moved to the item index.
const path = "/api/links/sync/owner";

it("keeps the legacy Links probe and subscription scoped to the signed-in browser account", async () => {
  using sqlite = new Database(":memory:");
  const { env, request, cookies, signIn, origin } = await setupWorker(sqlite);
  const cookie = cookies(await signIn(password));
  const project = vi.fn(async () => {});
  const forwarded = new Response(null, { status: 204 });
  const fetch = vi.fn(async (_request: Request) => forwarded);
  const getByName = vi.fn(() => ({ project, fetch }));
  env.SAVED_LINKS = { getByName } as unknown as WorkerEnv["SAVED_LINKS"];

  const probe = (url: string, headers: HeadersInit = {}) =>
    request(url, { method: "HEAD", headers });
  expect((await probe(path)).status).toBe(401);
  expect((await probe("/api/links/sync/other", { cookie })).status).toBe(403);
  expect((await probe(path, { cookie })).status).toBe(204);

  const upgrade = { origin, upgrade: "websocket" };
  expect((await request(path, { headers: upgrade })).status).toBe(401);
  expect(
    (
      await request("/api/links/sync/other", {
        headers: { ...upgrade, cookie },
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await request(path, {
        headers: { ...upgrade, cookie, origin: "https://other.example" },
      })
    ).status,
  ).toBe(403);
  expect((await request(path, { headers: { cookie, origin } })).status).toBe(
    426,
  );
  expect(getByName).not.toHaveBeenCalled();

  const response = await request(path, { headers: { ...upgrade, cookie } });
  expect(response).toBe(forwarded);
  expect(getByName).toHaveBeenCalledExactlyOnceWith("owner");
  expect(project).toHaveBeenCalledOnce();
  expect(project).toHaveBeenCalledBefore(fetch);
  expect(fetch).toHaveBeenCalledOnce();
  const { headers } = fetch.mock.calls[0]![0];
  expect(JSON.parse(headers.get("x-yielded-address")!)).toMatchObject({
    id: "owner",
  });
  expect(JSON.parse(headers.get("x-yielded-session")!)).toMatchObject({
    actorId: "owner",
    principal: { _tag: "Browser", accountId: "owner" },
  });
});
