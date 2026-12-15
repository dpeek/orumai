import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { previewAccess } from "./preview-access.ts";
import {
  seededLogin,
  legacyChatLogin,
  type FixtureLogin,
} from "./preview-login.ts";
import { productionEnvFile } from "../production-release.ts";
import {
  checkoutPreview,
  resolvePreviewRef,
  setupPreview,
  updateChatPreview,
  type PreviewRef,
} from "./preview-git.ts";
import { resolveBunCache } from "./run.ts";
import { runTarget, sessionUrl } from "./run-preview.ts";
import { listenForPreviews, type PreviewSelector } from "./preview-proxy.ts";
import { sandboxArgsFor, sandboxCommand } from "./sandbox.ts";
import { withProjectSession } from "./session.ts";
import { commandEnv } from "./workflow.ts";

type Options = {
  projects: readonly string[];
  port: number;
  idleSeconds: number;
  accessConfig?: string;
};

export async function localProjects(
  projects: readonly string[],
  domain = "localhost",
) {
  const routes = new Map<string, string>();
  for (const project of projects) {
    const match = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)=(.+)$/u.exec(
      project,
    );
    if (!match) throw new Error("Use name=directory, for example orumai=.");
    const host = match[1] + "." + domain;
    if (routes.has(host)) throw new Error("Duplicate preview host " + host);
    const repo = await realpath(match[2]!);
    if ([...routes.values()].includes(repo))
      throw new Error("Register each checkout only once.");
    const manifest = await Bun.file(join(repo, "package.json"))
      .json()
      .catch(() => null);
    // A Git preview can select a revision with a session script even when
    // the working tree does not have one.
    const git = await stat(join(repo, ".git")).catch(() => null);
    if (
      !git &&
      (typeof manifest?.scripts?.["orumai:session"] !== "string" ||
        !manifest.scripts["orumai:session"].trim())
    )
      throw new Error(`Define orumai:session in ${repo}/package.json.`);
    routes.set(host, repo);
  }
  return routes;
}

type Target = {
  url: URL;
  signal: AbortSignal;
  sha?: string;
  login?: FixtureLogin;
};

// One lifetime per checkout. Keep a closing lifetime in the map until its
// process group is gone, even if a new visitor arrives during idle shutdown.
export function previewSessions(options: {
  root: string;
  idleMs: number;
  sandbox: (repo: string, directory: string) => string[];
  bunCache?: string;
  previewHome?: string;
  fixtureRepo?: string;
}) {
  const sessions = new Map<string, ReturnType<typeof launch>>();
  function launch(
    host: string,
    source: string,
    port: number,
    allowLogin: boolean,
    revision?: { sha: string; origin: boolean; chat?: string },
  ) {
    const stop = new AbortController();
    const ready = Promise.withResolvers<Target>();
    let syncChat: (() => Promise<void>) | undefined;
    let users = 0;
    let closing = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = join(options.root, host);
    const repo = revision ? join(run, "checkout") : source;
    const done = (async () => {
      console.log(`Starting ${host}${revision ? " at " + revision.sha : ""}`);
      await mkdir(run, { recursive: true, mode: 0o700 });
      if (revision) {
        const setup = AbortSignal.any([
          stop.signal,
          AbortSignal.timeout(180_000),
        ]);
        await mkdir(repo, { mode: 0o700 });
        await checkoutPreview(
          source,
          repo,
          revision.sha,
          revision.origin,
          setup,
        );
        await setupPreview(
          repo,
          run,
          options.sandbox(repo, options.bunCache ?? repo),
          {
            ...commandEnv,
            ...(options.bunCache && {
              BUN_INSTALL_CACHE_DIR: options.bunCache,
            }),
          },
          setup,
        );
      }
      await withProjectSession(
        {
          repo,
          run,
          signal: stop.signal,
          env: commandEnv,
          sandbox: (directory) => options.sandbox(repo, directory),
        },
        async (session, signal) => {
          const url = sessionUrl(session.env?.ORUMAI_SESSION_URL, port);
          signal.throwIfAborted();
          if (revision?.chat) {
            const label = revision.chat;
            let pending: Promise<void> | undefined;
            const sync = async () => {
              const next = await runTarget(label, port, options.previewHome);
              if (!next.sha || next.sha === revision.sha) return;
              const updated = await updateChatPreview(
                source,
                repo,
                revision.sha,
                next.sha,
                AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
              );
              if (updated) revision.sha = next.sha;
              else stop.abort(); // Dependency changes require a new setup.
            };
            // A request can arrive while Git has changed the files but has
            // not yet finished checkout. Wait for the same update as HMR.
            syncChat = () =>
              (pending ??= sync().finally(() => {
                pending = undefined;
              }));
            await syncChat();
            signal.throwIfAborted();
          }
          let login: FixtureLogin | undefined;
          if (
            allowLogin &&
            session.browser &&
            new URL(session.browser.url).origin === url.origin
          ) {
            if (session.browser.fixtureLogin === true) login = seededLogin;
            else if (
              revision?.chat &&
              session.browser.fixtureLogin === undefined
            )
              login = await legacyChatLogin(
                run,
                session.env?.ORUMAI_SESSION_ENV_FILE,
              ).catch(() => undefined);
          }
          ready.resolve({
            ...(login ? { login } : {}),
            url,
            signal,
            get sha() {
              return revision?.sha;
            },
          });
          console.log(`Ready ${host}`);
          if (syncChat) {
            // HMR subscribers may make no HTTP requests between edits.
            while (!signal.aborted) {
              await delay(400, undefined, { signal }).catch(() => {});
              if (!signal.aborted) await syncChat();
            }
          } else await once(signal, "abort");
          // Block new acquisitions during cleanup after an unexpected exit.
          closing = true;
        },
      );
    })()
      .finally(async () => {
        if (revision) await rm(repo, { recursive: true, force: true });
      })
      .catch((error: unknown) => {
        ready.reject(error);
        if (!stop.signal.aborted)
          console.error(
            `${host} failed: ${error instanceof Error ? error.message : String(error)}`,
          );
      })
      .finally(() => {
        closing = true;
        clearTimeout(timer);
        sessions.delete(host);
        console.log(`Stopped ${host}`);
      });
    return {
      stop,
      done,
      get sha() {
        return revision?.sha;
      },
      async syncChat() {
        await ready.promise;
        await syncChat?.();
      },
      get closing() {
        return closing || stop.signal.aborted;
      },
      acquire() {
        clearTimeout(timer);
        users++;
        return {
          ready: ready.promise,
          release() {
            users--;
            if (!users && !closing)
              timer = setTimeout(() => stop.abort(), options.idleMs);
          },
        };
      },
    };
  }
  const shutdown = new AbortController();
  const resolving = new Map<string, Promise<string>>();
  function resolve(host: string, repo: string, ref: PreviewRef) {
    const pending = resolving.get(host);
    if (pending) return pending;
    const signal = AbortSignal.any([
      shutdown.signal,
      AbortSignal.timeout(30_000),
    ]);
    const result = resolvePreviewRef(repo, ref, signal).finally(() =>
      resolving.delete(host),
    );
    resolving.set(host, result);
    return result;
  }
  return {
    async acquire(
      host: string,
      repo: string,
      port: number,
      ref?: PreviewSelector,
      refresh = false,
    ) {
      const allowLogin = repo === options.fixtureRepo;
      let current = sessions.get(host);
      let revision: { sha: string; origin: boolean; chat?: string } | undefined;
      if (ref?.kind === "run") {
        const target = await runTarget(ref.name, port, options.previewHome);
        if (target.url) {
          return {
            ready: Promise.resolve({
              ...target,
              signal: shutdown.signal,
              ...(allowLogin && target.fixtureLogin
                ? { login: seededLogin }
                : {}),
            }),
            release() {},
          };
        }
        repo = target.archive;
        revision = {
          sha: target.sha,
          origin: false,
          ...(ref.name.endsWith("--chat") ? { chat: ref.name } : {}),
        };
      } else {
        if (
          current &&
          !current.closing &&
          (!refresh || !ref || ref.kind === "commit")
        )
          return current.acquire();
        revision = ref && {
          sha: await resolve(host, repo, ref),
          origin: ref.kind === "origin",
        };
      }
      while (!shutdown.signal.aborted) {
        current = sessions.get(host);
        if (!current) {
          current = launch(host, repo, port, allowLogin, revision);
          sessions.set(host, current);
          return current.acquire();
        }
        if (
          revision?.chat &&
          !current.closing &&
          current.sha !== revision.sha
        ) {
          await current.syncChat();
        }
        if (
          !current.closing &&
          (revision?.chat || current.sha === revision?.sha)
        )
          return current.acquire();
        current.stop.abort();
        await current.done;
      }
      throw new Error("Preview proxy stopped.");
    },
    async close() {
      shutdown.abort();
      await Promise.allSettled(resolving.values());
      await Promise.all(
        [...sessions.values()].map(({ stop, done }) => {
          stop.abort();
          return done;
        }),
      );
    },
  };
}

export async function runLocalPreviews({
  projects,
  port,
  idleSeconds,
  accessConfig,
}: Options) {
  if (port < 1 || port > 65535)
    throw new Error("Choose a port from 1 through 65535.");
  if (idleSeconds < 1 || idleSeconds * 1000 > 2_147_483_647)
    throw new Error("Choose an idle timeout from 1 through 2147483 seconds.");
  const access =
    accessConfig === undefined
      ? undefined
      : previewAccess(await Bun.file(accessConfig).json());
  const routes = await localProjects(projects, access?.domain);
  if (!Bun.which("codex"))
    throw new Error("Install Codex to sandbox preview sessions.");
  const bunCache = await resolveBunCache(
    process.cwd(),
    AbortSignal.timeout(10_000),
  );
  const fixtureRepo =
    access?.orumaiFixtureLogin &&
    routes.get(access.orumaiFixtureLogin + "." + access.domain);
  if (access?.orumaiFixtureLogin && !fixtureRepo)
    throw new Error(
      "Register the Orumai fixture login project before starting previews.",
    );
  const root = await mkdtemp(join(tmpdir(), "oru-previews-"));
  const sessions = previewSessions({
    ...(fixtureRepo ? { fixtureRepo } : {}),
    root,
    idleMs: idleSeconds * 1000,
    bunCache,
    sandbox: (repo, directory) =>
      sandboxCommand(
        sandboxArgsFor(
          [directory],
          [join(repo, ".git")],
          [
            ...new Set([
              join(homedir(), ".oru", "runner-preview"),
              join(homedir(), ".cloudflared"),
              productionEnvFile(repo),
              join(repo, ".env.production"),
              join(repo, ".env"),
            ]),
          ],
        ),
      ),
  });
  const shutdown = new AbortController();
  const stop = () => shutdown.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const proxy = await listenForPreviews(
      routes,
      port,
      sessions.acquire,
      access,
    );
    try {
      for (const host of routes.keys()) {
        const base = access
          ? `https://${host}/`
          : `http://${host}:${proxy.port}/`;
        console.log(base);
        console.log(
          `  Git previews: ${base.replace(".", "--<branch-or-sha>.")} or ${base}?oru-branch=<name>`,
        );
      }
      console.log(`Session logs in ${root} until exit. Press Ctrl+C to stop.`);
      if (!shutdown.signal.aborted) await once(shutdown.signal, "abort");
    } finally {
      proxy.close();
    }
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    await sessions.close();
    await rm(root, { recursive: true, force: true });
  }
}
