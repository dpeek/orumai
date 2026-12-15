import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { connect, createServer, type Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { PreviewError, previewGit } from "./preview-git.ts";

export const previewHome = join(homedir(), ".oru", "runner-preview");
const shaPattern = /^[0-9a-f]{40}$/u;
const labelPattern = /^[a-z0-9][a-z0-9-]{0,62}$/u;

export function sessionUrl(origin: string | undefined, port: number) {
  const url = URL.parse(origin ?? "");
  if (
    !origin ||
    !url ||
    !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):[1-9]\d{0,4}\/?$/u.test(
      origin,
    ) ||
    !url.port ||
    Number(url.port) === port
  )
    throw new Error(
      "Expected ORUMAI_SESSION_URL to be a separate loopback HTTP origin with a port.",
    );
  return url;
}

function paths(home: string, label: string) {
  if (!labelPattern.test(label))
    throw new PreviewError(404, "Unknown preview.");
  const root = join(home, "runs");
  const id = createHash("sha256").update(label).digest("hex").slice(0, 24);
  return {
    root,
    record: join(root, label + ".json"),
    socketPath: join(root, id + ".sock"),
    archive: join(root, label.split("--").slice(0, -1).join("--") + ".git"),
  };
}

export type LivePreview = {
  url: string;
  checkpoint: (revision: string) => Promise<void>;
  finish: (published?: string) => Promise<void>;
};

export async function previewFor(
  repository: string,
  runId: string,
  home = previewHome,
) {
  const config = Bun.file(join(home, "access.json"));
  if (!(await config.exists())) return;
  const { domain, repositories } = await config.json();
  const project = repositories?.[repository];
  if (
    typeof project !== "string" ||
    !labelPattern.test(project) ||
    typeof domain !== "string" ||
    !/^[a-z0-9.-]+$/u.test(domain)
  )
    return;
  const key = runId === "chat" ? "chat" : "r" + runId.replaceAll("-", "");
  if (key !== "chat" && !/^r[a-f0-9]{32}$/u.test(key))
    throw new Error("Invalid preview run ID.");
  const label = project + "--" + key;
  const { root, record, socketPath, archive } = paths(home, label);
  const url = "https://" + label + "." + domain + "/";

  async function save(sha: string, live?: string, fixtureLogin = false) {
    const temp = record + "." + crypto.randomUUID();
    await writeFile(
      temp,
      JSON.stringify({ sha, live, ...(fixtureLogin ? { fixtureLogin } : {}) }),
      { mode: 0o600 },
    );
    await rename(temp, record);
  }

  // One content-addressed Git archive per registered project. The preview
  // checkout is disposable; these refs survive task cleanup and force pushes.
  async function snapshot(
    repo: string,
    revision?: string,
    sandbox: string[] = [],
  ) {
    const signal = AbortSignal.timeout(30_000);
    const git = async (cwd: string, args: string[]) => {
      const result = await previewGit(
        cwd,
        signal,
        args,
        false,
        cwd === repo ? sandbox : [],
      );
      if (result.exitCode)
        throw new Error("Could not save the preview revision.");
      return result.stdout;
    };
    let sha = revision;
    if (!sha) {
      // stash create leaves the worktree, index and stash list in place.
      sha = await git(repo, [
        "-c",
        "user.name=Oru",
        "-c",
        "user.email=oru@localhost",
        "stash",
        "create",
      ]);
    }
    sha ||= await git(repo, ["rev-parse", "HEAD"]);
    if (!shaPattern.test(sha)) throw new Error("Invalid preview revision.");
    await mkdir(root, { recursive: true, mode: 0o700 });
    if (!(await Bun.file(join(archive, "HEAD")).exists()))
      await git(root, ["init", "--quiet", "--bare", "--template=", archive]);
    await git(archive, [
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-recurse-submodules",
      "--no-write-fetch-head",
      "--no-auto-maintenance",
      "--",
      repo,
      sha + ":refs/previews/" + sha,
    ]);
    return sha;
  }

  return {
    url,
    exists: () => Bun.file(record).exists(),
    async pin(repo: string, revision: string) {
      await save(await snapshot(repo, revision));
    },
    async live(
      repo: string,
      origin: string,
      signal: AbortSignal,
      sandbox: string[] = [],
      fixtureLogin = false,
    ): Promise<LivePreview> {
      const target = sessionUrl(origin, 0);
      let sha = await snapshot(repo, undefined, sandbox);
      signal.throwIfAborted();
      // The gateway connects through this runner-owned socket, never a
      // previously recorded TCP port that could have been reassigned.
      const sockets = new Set<Socket>();
      const relay = createServer((client) => {
        sockets.add(client);
        client.on("error", () => client.destroy());
        client.once("close", () => sockets.delete(client));
        client.once("readable", () => {
          if (!client.readableLength) return client.destroy();
          const upstream = connect(
            Number(target.port),
            target.hostname.replace(/^\[|\]$/gu, ""),
          );
          upstream.on("error", () => client.destroy());
          // On normal EOF, pipe ends the client after its buffered writes
          // drain. Destroying it on upstream close truncates large assets.
          client.once("close", () => upstream.destroy());
          client.pipe(upstream).pipe(client);
        });
      });
      relay.listen(socketPath);
      await once(relay, "listening");
      let closed = false;
      const stop = () => {
        if (closed) return;
        closed = true;
        relay.close();
        for (const client of sockets) client.destroy();
      };
      signal.addEventListener("abort", stop, { once: true });
      try {
        signal.throwIfAborted();
        await save(sha, target.origin, fixtureLogin);
      } catch (error) {
        stop();
        throw error;
      }
      return {
        url,
        async checkpoint(candidate: string) {
          sha = await snapshot(repo, candidate);
          await save(sha, target.origin, fixtureLogin);
        },
        async finish(published?: string) {
          signal.removeEventListener("abort", stop);
          stop();
          try {
            if (!published || published !== sha)
              sha = await snapshot(repo, published, sandbox);
          } finally {
            await save(sha);
          }
        },
      };
    },
  };
}

export async function runTarget(
  label: string,
  port: number,
  home = previewHome,
) {
  const { record, socketPath, archive } = paths(home, label);
  const { sha, live, fixtureLogin } = await Bun.file(record)
    .json()
    .catch(() => ({}));
  if (typeof sha !== "string" || !shaPattern.test(sha))
    throw new PreviewError(404, "No saved preview for this run.");
  if (typeof live === "string") {
    const url = sessionUrl(live, port);
    const socket = connect(socketPath);
    try {
      await once(socket, "connect");
      return { url, socketPath, fixtureLogin: fixtureLogin === true };
    } catch {
      // A hard stop can leave a socket file. Use the last saved checkpoint.
    } finally {
      socket.destroy();
    }
  }
  return { sha, archive };
}
