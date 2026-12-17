import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { ConfigProvider, Effect } from "effect";
import { ensureFixtureAccount } from "../apps/web/src/server/provision-owner.ts";
import { setupWorker } from "../apps/web/src/server/worker-test-fixture.ts";
import { devFixtureAccounts } from "./dev-fixture-login.ts";

it("seeds two independent regular logins without granting workspace membership", async () => {
  using sqlite = new Database(":memory:");
  const { env, signIn, cookies, call } = await setupWorker(sqlite);
  for (const account of devFixtureAccounts.slice(1)) {
    const provision = ensureFixtureAccount(env.DB, account).pipe(
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        ConfigProvider.fromEnvRecord({ AUTH_SECRET: env.AUTH_SECRET }),
      ),
    );
    await Effect.runPromise(provision);
    await Effect.runPromise(provision);
    const response = await signIn(account.password, account.email);
    expect(response.status).toBe(200);
    const session = cookies(response);
    expect(
      await (await call("/api/me", undefined, session)).json(),
    ).toMatchObject({ email: account.email });
    expect((await call("/api/account/users", undefined, session)).status).toBe(
      403,
    );
  }
  expect(
    sqlite
      .query(
        "SELECT count(DISTINCT workspace_id) AS n FROM account_initial_workspaces",
      )
      .get(),
  ).toEqual({ n: 3 });
  expect(
    sqlite.query("SELECT count(*) AS n FROM team_memberships").get(),
  ).toEqual({ n: 0 });
});
