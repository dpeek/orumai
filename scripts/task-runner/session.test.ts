import { expect, it } from "@effect/vitest";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withProjectSession } from "./session.ts";
import { commandEnv } from "./workflow.ts";

async function fixture(
  script: string,
  run: (directory: string) => Promise<void>,
) {
  const directory = await mkdtemp(join(tmpdir(), "orumai-session-test-"));
  try {
    await writeFile(
      join(directory, "package.json"),
      JSON.stringify({ scripts: { "orumai:session": "bun ./session.ts" } }),
    );
    await writeFile(join(directory, "session.ts"), script);
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const options = (directory: string, signal = AbortSignal.timeout(5_000)) => ({
  repo: directory,
  run: directory,
  env: commandEnv,
  sandbox: () => [],
  signal,
});

it("exports readiness and stops the project's service when the agent is cancelled", async () => {
  await fixture(
    `
    const server = Bun.serve({
      hostname: "127.0.0.1", port: 0, fetch: () => new Response("fixture")
    });
    const url = "http://127.0.0.1:" + server.port;
    console.log(JSON.stringify({
      type: "ready", version: 1, env: { ORUMAI_SESSION_URL: url }
    }));
    await Bun.stdin.text();
    await server.stop(true);
  `,
    async (directory) => {
      const cancellation = new AbortController();
      const signal = AbortSignal.any([
        cancellation.signal,
        AbortSignal.timeout(5_000),
      ]);
      let url: string | undefined;
      await expect(
        withProjectSession(
          options(directory, signal),
          async (ready, active) => {
            url = ready.env?.ORUMAI_SESSION_URL;
            expect(await (await fetch(url!)).text()).toBe("fixture");
            cancellation.abort(new Error("Cancelled fixture"));
            active.throwIfAborted();
          },
        ),
      ).rejects.toThrow("Cancelled fixture");
      expect(url).toBeDefined();
      await expect(
        fetch(url!, { signal: AbortSignal.timeout(1_000) }),
      ).rejects.toThrow();
      expect(existsSync(join(directory, "session"))).toBe(false);
      expect(existsSync(join(directory, "session.log"))).toBe(true);
    },
  );
});

it.each([
  { env: { PATH: "/unexpected" } },
  { env: { ORUMAI_SESSION_DIR: "/unexpected" } },
  { browser: { engine: "chrome", url: "https://example.com:43210" } },
])("rejects an invalid session handoff %#", async (fields) => {
  const ready = JSON.stringify({ type: "ready", version: 1, ...fields });
  await fixture(
    `console.log(${JSON.stringify(ready)}); await Bun.stdin.text();`,
    async (directory) => {
      await expect(
        withProjectSession(options(directory), async () => {
          throw new Error("The agent must not start.");
        }),
      ).rejects.toThrow("did not report valid readiness");
      expect(existsSync(join(directory, "session"))).toBe(false);
    },
  );
});

it("cleans up when the session never reports readiness", async () => {
  await fixture("await Bun.stdin.text();", async (directory) => {
    await expect(
      withProjectSession(
        { ...options(directory), startupMs: 150 },
        async () => {
          throw new Error("The agent must not start.");
        },
      ),
    ).rejects.toThrow("did not report valid readiness");
    expect(existsSync(join(directory, "session"))).toBe(false);
  });
});
