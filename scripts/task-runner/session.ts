import { Schema } from "effect";
import { mkdir, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { bunExecutable, stopProcessGroup } from "./processes.ts";
import { projectScriptArgs } from "./project-scripts.ts";

const loopbackUrl = Schema.String.check(
  Schema.makeFilter((value) => {
    try {
      const url = new URL(value);
      return (
        url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
        Boolean(url.port) &&
        !url.username &&
        !url.password
      );
    } catch {
      return false;
    }
  }),
);
const field = Schema.String.check(
  Schema.isMaxLength(4096),
  Schema.isPattern(/^[^\u0000-\u001f\u007f]*$/u),
);
const Browser = Schema.Struct({
  engine: Schema.Literals(["chrome", "headless-shell"]),
  url: loopbackUrl,
  webgpu: Schema.optionalKey(Schema.Boolean),
  readySelector: Schema.optionalKey(field),
  errorSelector: Schema.optionalKey(field),
  fixtureLogin: Schema.optionalKey(Schema.Boolean),
});
const NamedBrowser = Schema.Struct({
  ...Browser.fields,
  name: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9_]{0,31}$/u)),
});
export type SessionBrowser = typeof Browser.Type & { readonly name?: string };

const Ready = Schema.Struct({
  type: Schema.Literal("ready"),
  version: Schema.Literal(1),
  env: Schema.optionalKey(
    Schema.Record(
      Schema.String.check(
        Schema.isPattern(/^ORUMAI_SESSION_[A-Z][A-Z0-9_]{0,63}$/u),
      ),
      field,
    ),
  ),
  browser: Schema.optionalKey(Browser),
  browsers: Schema.optionalKey(
    Schema.Array(NamedBrowser).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(4),
    ),
  ),
});
const reserved = new Set(["ORUMAI_SESSION_DIR", "ORUMAI_SESSION_BROWSER"]);

async function readReady(stdout: ReadableStream<Uint8Array>) {
  const reader = stdout.getReader();
  const decoder = new TextDecoder();
  let line = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done)
        throw new Error(
          "The session closed stdout before reporting readiness.",
        );
      const text = decoder.decode(chunk.value, { stream: true });
      const newline = text.indexOf("\n");
      line += newline === -1 ? text : text.slice(0, newline);
      if (line.length > 16_384)
        throw new Error("The session readiness message exceeded 16 KiB.");
      if (newline < 0) continue;
      break;
    }
    const ready = Schema.decodeUnknownSync(Ready, {
      onExcessProperty: "error",
    })(JSON.parse(line));
    if (
      Object.keys(ready.env ?? {}).some(
        (key) => reserved.has(key) || key.startsWith("ORUMAI_SESSION_BROWSER_"),
      )
    )
      throw new Error("The session tried to replace a runner-owned value.");
    if (!ready.browsers) return ready;
    const names = new Set(ready.browsers.map(({ name }) => name));
    if (ready.browser || names.size !== ready.browsers.length)
      throw new Error(
        "Use either browser or a list of uniquely named browsers.",
      );
    // A preview can only auto-sign in as the owner. Do not offer owner
    // credentials when a project makes another fixture its default.
    const first = ready.browsers[0]!;
    if (first.fixtureLogin && first.name !== "owner")
      return { ...ready, browser: { ...first, fixtureLogin: false } };
    return { ...ready, browser: first };
  } finally {
    reader.releaseLock();
  }
}

export async function withProjectSession<T>(
  options: {
    repo: string;
    run: string;
    env: Record<string, string | undefined>;
    sandbox: (directory: string) => string[];
    signal: AbortSignal;
    startupMs?: number;
  },
  use: (ready: typeof Ready.Type, signal: AbortSignal) => Promise<T>,
) {
  const { repo, run, env, sandbox, signal } = options;
  signal.throwIfAborted();
  const directory = join(run, "session");
  const logPath = join(run, "session.log");
  await mkdir(directory, { mode: 0o700 });
  const lifetime = new AbortController();
  const active = AbortSignal.any([signal, lifetime.signal]);
  const startup = AbortSignal.any([
    active,
    AbortSignal.timeout(options.startupMs ?? 120_000),
  ]);
  let child: ReturnType<typeof Bun.spawn> | undefined;
  try {
    await using log = await open(logPath, "a", 0o600);
    const service = Bun.spawn(
      [
        ...sandbox(directory),
        bunExecutable(),
        ...projectScriptArgs("orumai:session"),
      ],
      {
        cwd: repo,
        env: { ...env, ORUMAI_SESSION_DIR: directory },
        detached: true,
        stdin: "pipe",
        stdout: "pipe",
        stderr: log.fd,
      },
    );
    child = service;
    const failure = new Error(
      "orumai:session exited before the agent finished.",
    );
    void service.exited.then(
      () => lifetime.abort(failure),
      () => lifetime.abort(failure),
    );
    const ready = await new Promise<typeof Ready.Type>((resolve, reject) => {
      const abort = () => reject(startup.reason);
      if (startup.aborted) abort();
      startup.addEventListener("abort", abort, { once: true });
      void readReady(service.stdout)
        .then(resolve, reject)
        .finally(() => {
          startup.removeEventListener("abort", abort);
        });
    }).catch((cause: unknown) => {
      throw new Error(
        `orumai:session did not report valid readiness. See ${logPath}.`,
        { cause },
      );
    });
    active.throwIfAborted();
    // Keep stdout draining. Projects use stderr for ongoing service logs.
    void service.stdout.pipeTo(new WritableStream()).catch(() => {});
    const result = await use(ready, active);
    active.throwIfAborted();
    return result;
  } catch (error) {
    if (lifetime.signal.aborted && !signal.aborted)
      throw new Error(`${lifetime.signal.reason.message} See ${logPath}.`, {
        cause: error,
      });
    throw error;
  } finally {
    try {
      if (child) {
        try {
          if (typeof child.stdin === "object") await child.stdin.end();
        } finally {
          await stopProcessGroup(child);
        }
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}
