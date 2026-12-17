import { expect, it } from "@effect/vitest";
import { withManagedBrowser, withManagedBrowsers } from "./managed-browser.ts";

function fixture(fail?: string) {
  const stopped: string[] = [];
  const options = {
    source: ".",
    logPath: "unused",
    requests: ["first", "second", "third"].map((name) => ({
      name,
      engine: "headless-shell" as const,
      url: "http://localhost:43210",
    })),
    signal: AbortSignal.timeout(5000),
  };
  const launch: typeof withManagedBrowser = async (
    { request, signal },
    use,
  ) => {
    const name = request.name ?? "default";
    if (name === fail) throw new Error("preflight failed");
    try {
      return await use(
        {
          directory: "/" + name,
          command: "/" + name + "/command",
          socket: "/" + name + "/agent.sock",
        },
        signal,
      );
    } finally {
      stopped.push(name);
    }
  };
  return { options, stopped, launch };
}

it("routes named browsers to separate bridges and keeps default aliases", async () => {
  const { options, launch, stopped } = fixture();
  const result = await withManagedBrowsers(
    options,
    async (browsers) => {
      expect(browsers.env).toEqual({
        ORUMAI_BROWSER: "/first/command",
        ORUMAI_SESSION_BROWSER: "/first/command",
        ORUMAI_SESSION_BROWSER_FIRST: "/first/command",
        ORUMAI_SESSION_BROWSER_SECOND: "/second/command",
        ORUMAI_SESSION_BROWSER_THIRD: "/third/command",
      });
      expect(browsers.sockets).toEqual([
        "/first/agent.sock",
        "/second/agent.sock",
        "/third/agent.sock",
      ]);
      expect(browsers.directories).toEqual(["/first", "/second", "/third"]);
      expect(stopped).toEqual([]);
      return 42;
    },
    launch,
  );
  expect(result).toBe(42);
  expect(stopped).toEqual(["third", "second", "first"]);
});

it("closes previous sessions if another browser cannot start", async () => {
  const { options, launch, stopped } = fixture("third");
  await expect(
    withManagedBrowsers(
      options,
      async () => {
        throw new Error("Agent should not start");
      },
      launch,
    ),
  ).rejects.toThrow("preflight failed");
  expect(stopped).toEqual(["second", "first"]);
});

it("keeps single browser handoffs unnamed", async () => {
  const { options, launch } = fixture();
  const env = await withManagedBrowsers(
    {
      ...options,
      requests: [{ engine: "chrome", url: "http://localhost:43210" }],
    },
    async (browsers) => browsers.env,
    launch,
  );
  expect(env).toEqual({
    ORUMAI_BROWSER: "/default/command",
    ORUMAI_SESSION_BROWSER: "/default/command",
  });
});
