import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";

const sha = /^[0-9a-f]{40}$/;
const main = "refs/remotes/origin/main";
const project = "apps/apple/Orumai.xcodeproj/project.pbxproj";

export class NoPublishedApp extends Error {}

// Match production-release.ts without loading the deployment toolchain on a Mac.
async function publishedRevision() {
  const response = await fetch("https://orumai.app/api/health", {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok)
    throw new Error(
      `Production health check returned HTTP ${response.status}.`,
    );
  const health = (await response.json()) as {
    ok?: unknown;
    sha?: unknown;
    versionId?: unknown;
  } | null;
  if (
    health?.ok !== true ||
    typeof health.sha !== "string" ||
    !sha.test(health.sha) ||
    typeof health.versionId !== "string" ||
    !health.versionId
  )
    throw new Error("Production did not confirm a published Orumai revision.");
  return health.sha;
}

// Only origin lookup and fetch need the user's Git configuration. Keep ambient
// repository selectors, checkout filters and hooks out of the build tree.
function git(cwd: string, args: string[], workTree?: string) {
  const command = args[0];
  const remote = command === "remote" || command === "fetch";
  const { HOME, PATH, TMPDIR, SSH_AUTH_SOCK, GIT_CONFIG_GLOBAL } = process.env;
  const result = spawnSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    env: {
      HOME,
      PATH,
      TMPDIR,
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_OPTIONAL_LOCKS: "0",
      GIT_WORK_TREE: workTree,
      GIT_TERMINAL_PROMPT: "0",
      GIT_ALLOW_PROTOCOL: "https:ssh:file",
      ...(remote
        ? { SSH_AUTH_SOCK, GIT_CONFIG_GLOBAL }
        : { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" }),
    },
    encoding: "utf8",
    timeout: command === "fetch" ? 120_000 : 15_000,
    maxBuffer: 8 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });
  // Arguments and Git diagnostics can contain a private remote URL.
  if (result.status !== 0)
    throw new Error(`Update failed during git ${command}.`);
  return result.stdout;
}

function ancestor(repo: string, previous: string, next: string): boolean {
  if (!sha.test(previous)) return false;
  try {
    // merge-base alone also peels annotated tags pointing at a commit.
    if (git(repo, ["cat-file", "-t", previous]).trim() !== "commit")
      return false;
    git(repo, ["merge-base", "--is-ancestor", previous, next]);
    return true;
  } catch {
    return false;
  }
}

/** The caller owns scratch and keeps it until all ancestry checks finish. */
export async function prepareUpdate(root: string, scratch: string) {
  const revision = await publishedRevision();
  const origin = git(root, ["remote", "get-url", "origin"]).trimEnd();
  const work = await mkdtemp(join(resolve(scratch), "source-"));
  const repo = join(work, "repository.git");
  const tree = join(work, "checkout");
  await mkdir(tree);
  git(work, ["init", "--bare", "--template=", repo]);
  // Borrow existing objects read-only. The fresh fetch still determines main.
  // Shallow clones lack the history required to verify ancestry.
  const objects = git(root, [
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "objects",
  ]).slice(0, -1);
  if (
    isAbsolute(objects) &&
    !/[\r\n]/.test(objects) &&
    git(root, ["rev-parse", "--is-shallow-repository"]).trim() === "false"
  )
    await writeFile(join(repo, "objects/info/alternates"), objects + "\n", {
      flag: "wx",
    });
  git(repo, [
    "fetch",
    "--no-tags",
    "--no-recurse-submodules",
    "--no-auto-maintenance",
    "--",
    /^[^/]+:/.test(origin) ? origin : resolve(root, origin),
    `refs/heads/main:${main}`,
  ]);
  if (!ancestor(repo, revision, main))
    throw new Error("The production revision is not on origin/main.");

  const entries = git(repo, [
    "ls-tree",
    "-r",
    "-z",
    revision,
    "--",
    "apps/apple",
  ])
    .split("\0")
    .filter(Boolean);
  if (entries.some((entry) => !/^100(644|755) blob /.test(entry)))
    throw new Error("Apple update contains a symlink or submodule.");
  if (
    !entries.some((entry) => entry.slice(entry.indexOf("\t") + 1) === project)
  )
    throw new NoPublishedApp(
      "The published revision does not yet include the Orumai Xcode project. Try again after the first Apple release.",
    );
  git(
    repo,
    ["checkout", "--no-recurse-submodules", revision, "--", "apps/apple"],
    tree,
  );
  const appleDir = join(tree, "apps/apple");
  const info = await readFile(join(appleDir, "Info.plist"), "utf8").catch(
    () => "",
  );
  if (!info.includes("$(ORUMAI_SOURCE_DIGEST)"))
    throw new NoPublishedApp(
      "The published Mac app predates source-based updates. Try again after the next Apple release.",
    );
  return {
    appleDir,
    revision,
    isAncestor: (previous: string) => ancestor(repo, previous, revision),
  };
}
