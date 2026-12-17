import { expect, it } from "@effect/vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchTool, tools } from "../src/tools.ts";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

it("names local sessions per checkout and respects explicit session names", () => {
  const browser = launchTool("browser", ["snapshot", "-i"], {});
  expect(browser.cmd.slice(-2)).toEqual(["snapshot", "-i"]);
  expect(browser.env.AGENT_BROWSER_SESSION).toMatch(/^oru-[a-f0-9]{12}$/);
  expect(browser.env.AGENT_BROWSER_SESSION).toBe(
    launchTool("browser", ["close"], {}).env.AGENT_BROWSER_SESSION,
  );
  expect(launchTool("desktop", ["version"], {}).env.AGENT_DESKTOP_SESSION).toBe(
    browser.env.AGENT_BROWSER_SESSION,
  );
  expect(
    launchTool("browser", [], { AGENT_BROWSER_SESSION: "worker-2" }).env
      .AGENT_BROWSER_SESSION,
  ).toBe("worker-2");
});

it("does not launch local tools when a runner session lacks a browser", () => {
  for (const env of [
    { ORUMAI_WORKFLOW: "task" },
    { ORUMAI_BROWSER: "" },
    { ORUMAI_SESSION_DIR: "/session" },
  ]) {
    expect(tools(env).browser.mode).toBe("unavailable");
    expect(() => launchTool("browser", ["snapshot"], env)).toThrow(
      "managed browser",
    );
    expect(() => launchTool("desktop", ["version"], env)).toThrow(
      "isolated desktop",
    );
  }
});

it("routes the session alias to the bridge and keeps the desktop unavailable", () => {
  const env = { ORUMAI_SESSION_BROWSER: "/fixture/agent-browser" };
  const args = ["screenshot", "evidence/step 1.png"];
  expect(launchTool("browser", args, env)).toEqual({
    cmd: [env.ORUMAI_SESSION_BROWSER, ...args],
    env,
  });
  expect(() => launchTool("desktop", [], env)).toThrow("isolated desktop");
});

it.skipIf(process.platform === "win32")(
  "preserves the managed bridge's input, output, flags and exit code",
  () => {
    const directory = mkdtempSync(join(tmpdir(), "oru bridge-"));
    try {
      const bridge = join(directory, "agent-browser");
      writeFileSync(
        bridge,
        `#!/usr/bin/env bun
console.log(JSON.stringify([Bun.argv.slice(2), await Bun.stdin.text()]));
console.error("bridge diagnostic");
process.exitCode = 37;
`,
        { mode: 0o700 },
      );
      writeFileSync(join(directory, "package.json"), "{}");
      const run = (args: string[], input = "") =>
        Bun.spawnSync([process.execPath, "--no-env-file", cli, ...args], {
          cwd: directory,
          env: {
            PATH: process.env.PATH,
            ORUMAI_BROWSER: bridge,
            ORUMAI_WORKFLOW: "task",
          },
          stdin: new TextEncoder().encode(input),
        });
      const listing = JSON.parse(run(["commands", "--json"]).stdout.toString());
      expect(listing.tools.browser.mode).toBe("managed");
      expect(listing.commands).toContain("browser");
      expect(listing.commands).not.toContain("desktop");
      const input = '[["fill","@e2","two words"]]';
      const result = run(["browser", "batch", "--bail"], input);
      expect(result.exitCode).toBe(37);
      expect(result.stderr.toString()).toContain("bridge diagnostic");
      expect(JSON.parse(result.stdout.toString())).toEqual([
        ["batch", "--bail"],
        input,
      ]);
      expect(run(["desktop", "guide"]).exitCode).toBe(0);
      expect(run(["desktop", "version"]).exitCode).toBe(1);
      rmSync(bridge);
      expect(run(["browser", "--version"]).exitCode).toBe(1);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

it("selects a named managed browser without passing session options to the bridge", () => {
  const env = {
    ORUMAI_BROWSER: "/owner",
    ORUMAI_SESSION_BROWSER_MEMBER: "/member",
    ORUMAI_SESSION_BROWSER_OWNER: "/owner",
  };
  expect(tools(env).browser.sessions).toEqual(["owner", "member"]);
  expect(
    launchTool("browser", ["--session", "member", "batch", "--bail"], env).cmd,
  ).toEqual(["/member", "batch", "--bail"]);
  expect(launchTool("browser", ["snapshot"], env).cmd).toEqual([
    "/owner",
    "snapshot",
  ]);
  for (const name of ["unknown", "MEMBER", "", "../member"]) {
    expect(() =>
      launchTool("browser", ["--session", name, "open"], env),
    ).toThrow("managed browser session");
  }
});
