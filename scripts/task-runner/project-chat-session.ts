import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";
import { imageUploadLimit } from "../../apps/web/src/image-upload.ts";
import { withAgentSession, type AgentSession } from "./agent-session.ts";
import {
  checkoutPreview,
  setupPreview,
  updateChatPreview,
} from "./preview-git.ts";
import { legacyChatLogin } from "./preview-login.ts";
import { bunExecutable } from "./processes.ts";
import {
  imageBase64Limit,
  readSessionImageScript,
  replyImage,
} from "./project-chat-images.ts";
import { tool } from "./project-chat-repository.ts";
import { sandboxArgsFor, sandboxCommand } from "./sandbox.ts";
import { captureCommand, commandEnv } from "./workflow.ts";

export type ChatRunner = {
  source: string;
  bunCache: string;
  denied: string[];
};

export const sessionTools = [
  tool(
    "run_command",
    "Run a shell command or test in a disposable sandbox of the saved draft. Use the repository tools to persist edits. The runner supplies ORUMAI_SESSION_* and ORUMAI_BROWSER when configured.",
    { command: { type: "string" } },
    ["command"],
  ),
  tool(
    "browser",
    'Use the managed agent-browser on the local app. Examples: ["snapshot","-i"], ["click","@e1"], ["screenshot"]. Screenshots return images. Use ["sessions"] to list sessions. Open paths relative to the local app.',
    {
      args: { type: "array", items: { type: "string" }, minItems: 1 },
      session: {
        type: "string",
        description: "Optional named browser, defaults to the first.",
      },
      input: {
        type: "string",
        description: "Standard input for batch or --stdin.",
      },
    },
    ["args"],
  ),
];

type Draft = {
  checkout: string;
  draft: string;
  previewUrl?: string | undefined;
};
type Active = AgentSession & { repo: string };
type Result = {
  text: string;
  imageUrl?: string;
  imageName?: string;
  failed?: boolean;
};

export async function chatBrowser(
  session: AgentSession,
  args: unknown,
): Promise<Result> {
  const request = args as { args?: string[]; input?: string; session?: string };
  if (
    !Array.isArray(request?.args) ||
    !request.args.length ||
    request.args.some((arg) => typeof arg !== "string")
  )
    throw new Error("Provide an array of browser arguments.");
  const { browsers, env, signal } = session;
  if (!browsers.length) throw new Error("This draft has no managed browser.");
  const names = browsers.map(({ name }) => name ?? "default").join(", ");
  const origin = env.ORUMAI_SESSION_URL;
  if (request.args[0] === "sessions")
    return {
      text: `Browsers: ${names}. Local app: ${origin ?? "already open"}`,
    };
  const bridge =
    request.session === undefined
      ? browsers[0]
      : browsers.find(({ name }) => (name ?? "default") === request.session);
  if (!bridge) throw new Error("Available browsers: " + names);
  const command = [...request.args];
  if (origin && command[0] === "open" && command[1]?.startsWith("/"))
    command[1] = new URL(command[1], origin).href;
  const response = await fetch("http://localhost/", {
    unix: bridge.socket,
    method: "POST",
    signal: AbortSignal.any([signal, AbortSignal.timeout(65_000)]),
    body: JSON.stringify({ args: command, input: request.input }),
  });
  const result = (await response.json()) as {
    code: number;
    stdout?: string;
    stderr?: string;
    screenshot?: { contents: string; path?: string };
  };
  return {
    text: result.screenshot
      ? "Screenshot for inspection."
      : (result.stderr || result.stdout || "Done").slice(0, 24000),
    failed: result.code !== 0,
    ...(result.screenshot && {
      imageUrl: "data:image/png;base64," + result.screenshot.contents,
      imageName: result.screenshot.path
        ? basename(result.screenshot.path)
        : "Screenshot.png",
    }),
  };
}

// A turn may only need repository tools. Prepare its sandbox on first use
// and keep the same browser state through ordinary edits, just like HMR.
export function projectChatSession(
  workspace: Draft,
  runner: ChatRunner,
  signal: AbortSignal,
  sandbox = sandboxCommand,
) {
  const { source, bunCache } = runner;
  const denied = [
    ...new Set([
      ...runner.denied,
      process.env.CODEX_HOME || join(homedir(), ".codex"),
      join(homedir(), ".ssh"),
      join(homedir(), ".config"),
      join(homedir(), ".aws"),
      join(homedir(), ".npmrc"),
    ]),
  ];
  const env = {
    ...commandEnv,
    BUN_INSTALL_CACHE_DIR: bunCache,
    ...(workspace.previewUrl && { ORUMAI_PREVIEW_URL: workspace.previewUrl }),
  };
  function start(draft: string) {
    const ready = Promise.withResolvers<Active>();
    const stop = new AbortController();
    const active = AbortSignal.any([signal, stop.signal]);
    const done = (async () => {
      active.throwIfAborted();
      const run = await realpath(await mkdtemp(join(tmpdir(), "oru-chat-")));
      try {
        const repo = join(run, "checkout");
        const args = (readOnly: string[], writable: string[] = []) =>
          sandboxArgsFor(
            [bunCache, ...writable],
            [join(repo, ".git"), ...readOnly],
            denied,
          );
        const setup = AbortSignal.any([active, AbortSignal.timeout(180_000)]);
        await mkdir(repo);
        await checkoutPreview(workspace.checkout, repo, draft, false, setup);
        const hasSession = await setupPreview(
          repo,
          run,
          sandbox(args([])),
          env,
          setup,
          false,
        );
        const hold = async (session: AgentSession) => {
          session.signal.throwIfAborted();
          ready.resolve({ ...session, repo });
          await once(session.signal, "abort");
        };
        if (!hasSession)
          return await hold({
            env: {},
            signal: active,
            sandbox: args([]),
            browsers: [],
            fixtureLogin: false,
          });
        await withAgentSession(
          {
            source,
            repo,
            run,
            env,
            signal: active,
            agentSandbox: args,
            sandbox: (directory) => sandbox(args([], [directory])),
            legacyLogin: (declared) =>
              legacyChatLogin(run, declared).catch(() => undefined),
          },
          hold,
        );
      } finally {
        await rm(run, { recursive: true, force: true });
      }
    })().catch(ready.reject);
    return {
      draft,
      ready: ready.promise,
      async close() {
        stop.abort();
        await done;
      },
    };
  }

  let current: ReturnType<typeof start> | undefined;
  async function acquire() {
    signal.throwIfAborted();
    if (current) {
      const session = await current.ready;
      if (!session.signal.aborted) {
        if (current.draft === workspace.draft) return session;
        // A formatter or test may have modified a file in the disposable
        // checkout. Recreate it if Git cannot apply the saved draft cleanly.
        const updated = await updateChatPreview(
          workspace.checkout,
          session.repo,
          current.draft,
          workspace.draft,
          AbortSignal.any([session.signal, AbortSignal.timeout(30_000)]),
        ).catch(() => false);
        if (updated) {
          current.draft = workspace.draft;
          return session;
        }
      }
      await current.close();
      signal.throwIfAborted();
    }
    current = start(workspace.draft);
    try {
      return await current.ready;
    } catch (error) {
      await current.close();
      current = undefined;
      throw error;
    }
  }

  return {
    async readImage(path: string) {
      const session = await current?.ready;
      if (!session || session.signal.aborted) return null;
      const result = await captureCommand(
        [
          ...sandbox(session.sandbox),
          bunExecutable(),
          "--no-env-file",
          "-e",
          readSessionImageScript,
          "--",
          path,
          String(imageUploadLimit),
        ],
        session.repo,
        AbortSignal.any([session.signal, AbortSignal.timeout(5_000)]),
        commandEnv,
        imageBase64Limit,
      );
      return result.exitCode === 0
        ? replyImage(result.stdout, basename(path))
        : null;
    },
    async call(name: string, input: unknown): Promise<Result> {
      const session = await acquire();
      if (name === "browser") return chatBrowser(session, input);
      const command = (input as { command?: unknown })?.command;
      if (name !== "run_command" || typeof command !== "string" || !command)
        throw new Error("Provide a shell command.");
      const timeout = AbortSignal.any([
        session.signal,
        AbortSignal.timeout(120_000),
      ]);
      const result = await captureCommand(
        [...sandbox(session.sandbox), "/bin/sh", "-c", command],
        session.repo,
        timeout,
        { ...env, ...session.env },
        12_000,
      );
      timeout.throwIfAborted();
      return {
        text: `Exit ${result.exitCode}\n${result.stdout}\n${result.stderr}`,
        failed: result.exitCode !== 0,
      };
    },
    async [Symbol.asyncDispose]() {
      await current?.close();
    },
  };
}
