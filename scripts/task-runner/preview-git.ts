import { open, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { bunExecutable, waitForProcessGroup } from "./processes.ts";
import { projectScriptArgs } from "./project-scripts.ts";
import { captureCommand, commandEnv, gitEnv } from "./workflow.ts";

export type PreviewRef = {
  kind: "branch" | "commit" | "origin";
  name: string;
};

export class PreviewError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const fullSha = /^[a-f0-9]{40}$/u;
export const commitPrefix = /^[a-f0-9]{7,40}$/u;

export async function previewGit(
  repo: string,
  signal: AbortSignal,
  args: string[],
  network = false,
  sandbox: string[] = [],
) {
  const result = await captureCommand(
    [
      ...sandbox,
      "git",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "protocol.ext.allow=never",
      ...args,
    ],
    repo,
    signal,
    {
      ...commandEnv,
      ...gitEnv,
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_OPTIONAL_LOCKS: "0",
      ...(!network && {
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      }),
    },
  );
  signal.throwIfAborted();
  return result;
}

// Resolve only literal branch names and unique commit object IDs. Never
// pass a URL fragment to Git's revision expression parser.
export async function resolvePreviewRef(
  source: string,
  ref: PreviewRef,
  signal: AbortSignal,
) {
  const { kind, name } = ref;
  const run = (args: string[], network = false) =>
    previewGit(source, signal, args, network);
  const missing = new PreviewError(
    404,
    "No matching branch or unique commit in this project.",
  );
  // Never let Git discover a parent repository outside this registration.
  if (!(await stat(join(source, ".git")).catch(() => null))) throw missing;
  if (kind === "commit") {
    if (!commitPrefix.test(name)) throw missing;
    const { stdout: sha } = await run(["rev-parse", "--disambiguate=" + name]);
    if (
      !fullSha.test(sha) ||
      (await run(["cat-file", "-t", sha])).stdout !== "commit"
    )
      throw missing;
    return sha;
  }

  // Only the explicit origin selector may contact a remote. A full ID
  // here can name a commit which has never been fetched in the source.
  if (kind === "origin" && fullSha.test(name)) return name;
  const branch = "refs/heads/" + name;
  if (
    !name ||
    name.startsWith("-") ||
    name.includes("\0") ||
    name.length > 1024 ||
    (await run(["check-ref-format", branch])).exitCode !== 0
  )
    throw new PreviewError(400, "Invalid Git branch name.");
  if (kind === "origin") {
    const remote = await run(
      ["ls-remote", "--refs", "--exit-code", "origin", branch],
      true,
    );
    if (remote.exitCode === 2) throw missing;
    const [sha, found] = remote.stdout.split("\t");
    if (remote.exitCode || !sha || !fullSha.test(sha) || found !== branch)
      throw new PreviewError(502, "Unable to resolve the branch at origin.");
    return sha;
  }

  for (const path of [branch, "refs/remotes/origin/" + name]) {
    const { stdout, exitCode } = await run([
      "show-ref",
      "--verify",
      "--hash",
      path,
    ]);
    if (!exitCode && fullSha.test(stdout)) return stdout;
  }
  throw missing;
}

export async function checkoutPreview(
  source: string,
  repo: string,
  sha: string,
  origin: boolean,
  signal: AbortSignal,
) {
  let remote = source;
  if (origin) {
    const result = await previewGit(
      source,
      signal,
      ["remote", "get-url", "origin"],
      true,
    );
    if (result.exitCode || !result.stdout)
      throw new Error("Missing project origin.");
    // Resolve local origin paths relative to the registered repository.
    remote = result.stdout.includes(":")
      ? result.stdout
      : resolve(source, result.stdout);
  }
  const init = await previewGit(repo, signal, [
    "init",
    "--quiet",
    "--template=",
  ]);
  if (init.exitCode) throw new Error("Preview git init failed.");
  await switchRevision(remote, repo, sha, origin, signal);
}

async function switchRevision(
  remote: string,
  repo: string,
  sha: string,
  origin: boolean,
  signal: AbortSignal,
  previous?: string,
) {
  const run = async (args: string[], network = false) => {
    const result = await previewGit(repo, signal, args, network);
    if (result.exitCode) throw new Error(`Preview git ${args[0]} failed.`);
  };
  await run(
    [
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-recurse-submodules",
      "--depth=1",
      "--",
      remote,
      sha,
    ],
    origin,
  );
  if (
    (await previewGit(repo, signal, ["cat-file", "-t", sha])).stdout !==
    "commit"
  )
    throw new PreviewError(404, "Expected a commit at this revision.");
  if (previous) {
    const changes = await previewGit(repo, signal, [
      "diff",
      "--quiet",
      "--no-ext-diff",
      previous,
      sha,
      "--",
      "package.json",
      ":(glob)**/package.json",
      "bun.lock",
      "bun.lockb",
      "package-lock.json",
      "pnpm-lock.yaml",
      "yarn.lock",
    ]);
    if (changes.exitCode !== 0) return false;
  }
  await run(["checkout", "--quiet", "--detach", sha]);
  return true;
}

// Switch just the disposable preview checkout. The running dev server
// observes ordinary source changes through its existing file watchers.
export const updateChatPreview = (
  archive: string,
  repo: string,
  previous: string,
  sha: string,
  signal: AbortSignal,
) => switchRevision(archive, repo, sha, false, signal, previous);

export async function setupPreview(
  repo: string,
  run: string,
  sandbox: string[],
  env: typeof commandEnv,
  signal: AbortSignal,
  requireSession = true,
) {
  const scripts = (
    await Bun.file(join(repo, "package.json"))
      .json()
      .catch(() => null)
  )?.scripts;
  const hasSession =
    typeof scripts?.["orumai:session"] === "string" &&
    !!scripts["orumai:session"].trim();
  if (requireSession && !hasSession)
    throw new PreviewError(
      422,
      "This revision needs an orumai:session script.",
    );
  if (!scripts?.["orumai:setup"]) return hasSession;
  const logPath = join(run, "setup.log");
  await using log = await open(logPath, "w", 0o600);
  signal.throwIfAborted();
  const child = Bun.spawn(
    [...sandbox, bunExecutable(), ...projectScriptArgs("orumai:setup")],
    {
      cwd: repo,
      env,
      detached: true,
      stdin: "ignore",
      stdout: log.fd,
      stderr: log.fd,
    },
  );
  const exit = await waitForProcessGroup(child, signal);
  signal.throwIfAborted();
  if (exit !== 0) throw new Error(`orumai:setup failed. See ${logPath}.`);
  return hasSession;
}
