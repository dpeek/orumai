import { Schema } from "effect";
import { existsSync } from "node:fs";
import { mkdtemp, open, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { toolExecutable } from "../../packages/devtools/src/executable.ts";
import { devFixtureLogin } from "../dev-fixture-login.ts";
import { bunExecutable, stopUnixProcessGroup } from "./processes.ts";
import type { SessionBrowser } from "./session.ts";
import { resolveBrowser } from "./settings.ts";
import { commandEnv } from "./workflow.ts";

const Request = Schema.Struct({
  args: Schema.Array(Schema.String),
  input: Schema.optionalKey(Schema.String),
});
const Batch = Schema.Array(Schema.Array(Schema.String));
const commands = new Set([
  "open",
  "snapshot",
  "click",
  "dblclick",
  "press",
  "hover",
  "focus",
  "fill",
  "type",
  "keyboard",
  "scroll",
  "scrollintoview",
  "get",
  "is",
  "eval",
  "wait",
  "read",
  "find",
  "tab",
  "frame",
  "select",
  "check",
  "uncheck",
  "console",
  "errors",
  "screenshot",
  "skills",
]);
const flags = new Set([
  "--json",
  "--stdin",
  "--text",
  "--fn",
  "--url",
  "--load",
  "--timeout",
  "--exact",
  "--selector",
  "--delta",
  "--annotate",
  "--full",
  "--outline",
  "--ref",
  "-i",
  "-u",
  "-c",
  "-s",
]);
const shellQuote = (value: string) =>
  "'" + value.replaceAll("'", "'\\''") + "'";

function validateCommand(args: readonly string[], origin: string) {
  const [name, action, target] = args;
  if (
    !name ||
    !commands.has(name) ||
    args.slice(1).some((arg) => arg.startsWith("-") && !flags.has(arg))
  )
    throw new Error(
      "This command or option is unavailable in the managed browser.",
    );
  if (
    name === "get" &&
    ![
      "text",
      "html",
      "value",
      "attr",
      "title",
      "url",
      "count",
      "box",
      "styles",
    ].includes(action ?? "")
  )
    throw new Error(
      "Use get with a page property, such as text, url, or count.",
    );
  if (
    name === "skills" &&
    ((action !== "list" && action !== "get") ||
      args
        .slice(2)
        .some((value) => value.includes("..") || value.startsWith("/")))
  )
    throw new Error(
      "Use skills list or skills get with a bundled skill or reference.",
    );
  if (name === "read" && action && !action.startsWith("-"))
    throw new Error("Open a page before reading it in the managed browser.");
  const destination =
    name === "open"
      ? action
      : name === "tab" && action === "new"
        ? target
        : undefined;
  if (
    destination !== undefined &&
    destination !== "about:blank" &&
    new URL(destination).origin !== origin
  )
    throw new Error(
      "The managed browser can open the project session's local URL.",
    );
}

function fullChrome() {
  const override = process.env.ORUMAI_CHROME;
  const candidates = override
    ? [override]
    : [
        ...(process.platform === "darwin"
          ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]
          : process.platform === "win32"
            ? [process.env.PROGRAMFILES, process.env.LOCALAPPDATA]
                .filter((path) => path !== undefined)
                .map((path) =>
                  join(path, "Google", "Chrome", "Application", "chrome.exe"),
                )
            : [
                Bun.which("google-chrome"),
                Bun.which("google-chrome-stable"),
                Bun.which("chromium"),
              ]),
      ];
  const browser = candidates.find((path) => path && existsSync(path));
  if (!browser)
    throw new Error(
      "Install full Chrome on the runner or set ORUMAI_CHROME to its executable.",
    );
  return resolve(browser);
}

// Only the runner can supply a legacy login, never the readiness message.
type BrowserRequest = SessionBrowser & {
  login?: { email: string; password: string };
};
type BrowserBridge = { command: string; socket: string; directory: string };

// Nest the lifetimes so cancellation, a failed preflight, or a dead daemon
// unwinds every browser already opened for this task.
export function withManagedBrowsers<T>(
  options: {
    source: string;
    logPath: string;
    requests: readonly BrowserRequest[];
    signal: AbortSignal;
  },
  use: (
    browsers: {
      env: Record<string, string>;
      directories: string[];
      sockets: string[];
    },
    signal: AbortSignal,
  ) => Promise<T>,
  launch = withManagedBrowser,
) {
  const { source, logPath, requests } = options;
  const env: Record<string, string> = {};
  const directories: string[] = [];
  const sockets: string[] = [];
  const start = (index: number, signal: AbortSignal): Promise<T> => {
    signal.throwIfAborted();
    const request = requests[index];
    if (!request) return use({ env, directories, sockets }, signal);
    return launch(
      { source, logPath, request, signal },
      async (bridge, active) => {
        if (index === 0) {
          env.ORUMAI_SESSION_BROWSER = bridge.command;
          env.ORUMAI_BROWSER = bridge.command;
        }
        if (request.name)
          env["ORUMAI_SESSION_BROWSER_" + request.name.toUpperCase()] =
            bridge.command;
        directories.push(bridge.directory);
        sockets.push(bridge.socket);
        return start(index + 1, active);
      },
    );
  };
  return start(0, options.signal);
}

export async function withManagedBrowser<T>(
  options: {
    source: string;
    logPath: string;
    request: BrowserRequest;
    signal: AbortSignal;
  },
  use: (browser: BrowserBridge, signal: AbortSignal) => Promise<T>,
) {
  const { source, logPath, request, signal } = options;
  const executablePath =
    request.engine === "chrome" ? fullChrome() : await resolveBrowser();
  const cli = toolExecutable(
    "agent-browser",
    join(source, "packages/devtools"),
  );
  const directory = await realpath(await mkdtemp(join(tmpdir(), "oru-ab-")));
  const control = new AbortController();
  const active = AbortSignal.any([signal, control.signal]);
  const native = join(directory, "run.sock");
  const bridge = join(directory, "agent.sock");
  const config = join(directory, "config.json");
  const command = join(directory, "agent-browser");
  const launcher = join(directory, "launch-browser");
  const bootstrap = crypto.randomUUID();
  const pidPath = join(directory, "run.pid");
  const readPid = async () => {
    const text = await Bun.file(pidPath)
      .text()
      .catch(() => "");
    const value = Number(text.trim());
    return Number.isSafeInteger(value) && value > 1 ? value : undefined;
  };
  const url = new URL(request.url);
  const env = {
    ...commandEnv,
    HOME: directory,
    XDG_CONFIG_HOME: directory,
    AGENT_BROWSER_CONFIG: config,
    AGENT_BROWSER_SOCKET_DIR: directory,
    AGENT_BROWSER_SESSION: "run",
    AGENT_BROWSER_NO_VERSION_CHECK: "1",
    AGENT_BROWSER_ALLOWED_DOMAINS: [
      url.hostname,
      "localhost",
      "127.0.0.1",
    ].join(","),
    AGENT_BROWSER_PROXY: "direct://",
    AGENT_BROWSER_EXECUTABLE_PATH: launcher,
    AGENT_BROWSER_WEBGPU: request.webgpu ? "1" : undefined,
  };
  let pid: number | undefined;
  let monitor: ReturnType<typeof setInterval> | undefined;
  let server:
    { stop(closeActiveConnections?: boolean): Promise<void> } | undefined;
  try {
    await writeFile(
      launcher,
      [
        "#!/bin/sh",
        `[ "$ORUMAI_BROWSER_BOOTSTRAP" = ${shellQuote(bootstrap)} ] || { echo "The managed browser is unavailable." >&2; exit 1; }`,
        `exec ${shellQuote(executablePath)} "$@"`,
        "",
      ].join("\n"),
      { mode: 0o700 },
    );
    await writeFile(
      config,
      JSON.stringify({
        allowedDomains: env.AGENT_BROWSER_ALLOWED_DOMAINS.split(","),
        contentBoundaries: true,
        proxy: "direct://",
        idleTimeout: "35m",
        executablePath: launcher,
        webgpu: request.webgpu ?? false,
      }),
      { mode: 0o600 },
    );
    const verifyDaemon = async () => {
      active.throwIfAborted();
      if (
        !pid ||
        !(await stat(native).catch(() => undefined))?.isSocket() ||
        (await readPid()) !== pid
      )
        throw new Error("The runner's managed browser daemon is unavailable.");
    };
    const call = async (
      args: readonly string[],
      input?: string,
      start = false,
    ) => {
      if (!start) await verifyDaemon();
      const cliExit = Bun.spawn([cli, ...args], {
        cwd: directory,
        env: start ? { ...env, ORUMAI_BROWSER_BOOTSTRAP: bootstrap } : env,
        stdin: input === undefined ? "ignore" : new Blob([input]),
        stdout: "pipe",
        stderr: "pipe",
        signal: AbortSignal.any([active, AbortSignal.timeout(30_000)]),
      });
      const [code, stdout, stderr] = await Promise.all([
        cliExit.exited,
        new Response(cliExit.stdout).text(),
        new Response(cliExit.stderr).text(),
      ]);
      return { code, stdout, stderr };
    };
    const preflight = async (args: string[], start?: boolean) => {
      const result = await call(args, undefined, start);
      const log = await open(logPath, "a", 0o600);
      try {
        await log.write(result.stdout + result.stderr);
      } finally {
        await log.close();
      }
      if (result.code !== 0)
        throw new Error(
          `Agent Browser preflight failed for ${request.name ?? "default"}. See ${logPath}.`,
        );
      return result.stdout;
    };
    await preflight(["open", url.href], true);
    pid = await readPid();
    await verifyDaemon();
    if (request.fixtureLogin || request.login) {
      const login = devFixtureLogin(request.name, request.login);
      await preflight(["wait", login.waitFor]);
      const result = await call(
        ["batch", "--bail"],
        JSON.stringify(login.commands),
      );
      if (result.code !== 0)
        throw new Error("Could not sign in to the seeded dev workspace.");
    }
    if (request.readySelector)
      await preflight([
        "wait",
        request.errorSelector
          ? `${request.readySelector}, ${request.errorSelector}`
          : request.readySelector,
      ]);
    if (
      request.errorSelector &&
      Number(
        (await preflight(["get", "count", request.errorSelector])).trim(),
      ) !== 0
    )
      throw new Error(
        `The local page reported an error during browser preflight. See ${logPath}.`,
      );

    await writeFile(
      command,
      [
        "#!/bin/sh",
        `exec ${shellQuote(bunExecutable())} --no-env-file ${shellQuote(join(process.env.ORUMAI_INSTALLED_CLIENTS ?? join(source, "scripts", "task-runner"), "browser-client.ts"))} ${shellQuote(bridge)} "$@"`,
        "",
      ].join("\n"),
      { mode: 0o700 },
    );
    server = Bun.serve({
      unix: bridge,
      maxRequestBodySize: 256 * 1024,
      async fetch(incoming) {
        try {
          if (incoming.method !== "POST")
            return new Response(null, { status: 405 });
          const { args, input } = Schema.decodeUnknownSync(Request)(
            await incoming.json(),
          );
          if (args[0] === "batch") {
            if (args.length > 2 || (args[1] && args[1] !== "--bail"))
              throw new Error("Use batch or batch --bail.");
            const commands = Schema.decodeUnknownSync(Batch)(
              JSON.parse(input ?? "[]"),
            );
            for (const command of commands) {
              validateCommand(command, url.origin);
              if (command[0] === "screenshot" || command.includes("--stdin"))
                throw new Error(
                  "Run screenshot and stdin commands individually.",
                );
            }
            return Response.json(await call(args, JSON.stringify(commands)));
          }
          validateCommand(args, url.origin);
          if (args[0] !== "screenshot")
            return Response.json(await call(args, input));
          const paths = args.slice(1).filter((arg) => !arg.startsWith("-"));
          if (paths.length > 1) throw new Error("Provide one screenshot path.");
          const path = paths[0] ?? `screenshot-${Date.now()}.png`;
          const capture = join(directory, `capture-${crypto.randomUUID()}.png`);
          try {
            const result = await call([
              "screenshot",
              capture,
              ...args.slice(1).filter((arg) => arg.startsWith("-")),
            ]);
            if (result.code !== 0) return Response.json(result);
            const contents = Buffer.from(
              await Bun.file(capture).arrayBuffer(),
            ).toString("base64");
            return Response.json({
              ...result,
              stdout: result.stdout.replaceAll(capture, path),
              screenshot: { path, contents },
            });
          } finally {
            await rm(capture, { force: true });
          }
        } catch (error) {
          return Response.json({
            code: 1,
            stderr:
              (error instanceof Error ? error.message : String(error)) + "\n",
          });
        }
      },
    });
    monitor = setInterval(() => {
      void verifyDaemon().catch((error: unknown) => control.abort(error));
    }, 500);
    const result = await use({ command, socket: bridge, directory }, active);
    active.throwIfAborted();
    return result;
  } finally {
    clearInterval(monitor);
    control.abort();
    try {
      await server?.stop(true);
      const current = await readPid();
      if (current || pid) {
        const close = Bun.spawn([cli, "close"], {
          cwd: directory,
          env,
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
          signal: AbortSignal.timeout(5_000),
        });
        await close.exited;
        for (const owned of new Set([pid, current]))
          if (owned) await stopUnixProcessGroup(owned);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}
