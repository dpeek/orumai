import { mkdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { Schema } from "effect";
import { GitSha, githubRepository } from "./git.ts";
import { waitForProcessGroup } from "./processes.ts";
import { captureCommand, commandEnv, gitEnv } from "./workflow.ts";
import type {
  ProjectChatClaim,
  ProjectChatRevision,
} from "../../apps/web/src/project-chat-contract.ts";

type Revision = typeof ProjectChatRevision.Type;
const isolatedGitConfig = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_NO_REPLACE_OBJECTS: "1",
  GIT_OPTIONAL_LOCKS: "0",
};
const git = async (args: string[], directory: string, signal: AbortSignal) => {
  const result = await captureCommand(
    ["git", "-c", "core.hooksPath=/dev/null", ...args],
    directory,
    signal,
    args[0] === "fetch"
      ? { ...commandEnv, ...gitEnv }
      : { ...commandEnv, ...gitEnv, ...isolatedGitConfig },
  );
  signal.throwIfAborted();
  if (result.exitCode !== 0)
    throw new Error(`Project chat Git operation failed (${args[0]}).`);
  return result.stdout;
};

export async function projectChatCheckout(
  root: string,
  claim: typeof ProjectChatClaim.Type,
  remote: string,
  signal: AbortSignal,
) {
  const directory = join(root, claim.project.id, claim.sessionId);
  const checkout = join(directory, "repository");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const marker = Bun.file(join(directory, "revision.json"));
  const branch = claim.project.baseBranch;
  const { repositoryUrl } = claim.project;
  const sha = await (async () => {
    if (await marker.exists()) {
      const saved = Schema.decodeUnknownSync(GitSha)(await marker.json());
      if ((await git(["rev-parse", "HEAD"], checkout, signal)) !== saved)
        throw new Error("The project chat checkout changed.");
      return saved;
    }
    if (claim.revision || claim.previousSequence !== null)
      throw new Error(
        "The project chat checkout is unavailable. Refresh the repository to start a new session.",
      );
    await rm(checkout, { recursive: true, force: true });
    await mkdir(checkout, { mode: 0o700 });
    await git(["init", "--quiet", "--template="], checkout, signal);
    // The production caller supplies a GitHub origin resolved by the runner.
    await git(
      [
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-recurse-submodules",
        "--",
        remote,
        `refs/heads/${branch}`,
      ],
      checkout,
      signal,
    );
    const fetched = Schema.decodeUnknownSync(GitSha)(
      await git(["rev-parse", "FETCH_HEAD"], checkout, signal),
    );
    await git(["checkout", "--quiet", "--detach", fetched], checkout, signal);
    await Bun.write(marker, JSON.stringify(fetched));
    return fetched;
  })();
  if (
    claim.revision &&
    (claim.revision.branch !== branch || claim.revision.commit !== sha)
  )
    throw new Error(
      "The inspected revision differs from the saved project chat session.",
    );
  return {
    directory: await realpath(directory),
    checkout: await realpath(checkout),
    revision: { branch, commit: sha } satisfies Revision,
    repository: githubRepository(repositoryUrl),
    projectId: claim.project.id,
  };
}

type Inspection = { checkout: string; revision: Revision };
const field = (description: string) => ({ type: "string", description });
const tool = (
  name: string,
  description: string,
  properties: Record<string, object>,
  required: string[],
) => ({
  type: "function",
  name,
  description,
  inputSchema: {
    type: "object",
    properties,
    required,
    additionalProperties: false,
  },
});
const pathField = field("Repository-relative path");
export const repositoryTools = [
  tool(
    "list_files",
    "List tracked files and directories at the given path in the inspected revision.",
    { path: pathField },
    [],
  ),
  tool(
    "read_file",
    "Read a tracked text file at the inspected revision. Use startLine to continue a long file.",
    {
      path: pathField,
      startLine: { type: "integer", minimum: 1 },
    },
    ["path"],
  ),
  tool(
    "search_repository",
    "Find literal, case-sensitive text in tracked files at the inspected revision.",
    {
      text: field("Literal text to find"),
      path: pathField,
    },
    ["text"],
  ),
];

const outputLimit = 24_000;
const sourceLimit = 256_000;
const inspectionEnv = {
  PATH: commandEnv.PATH,
  LC_ALL: "C",
  ...isolatedGitConfig,
};

async function inspectGit(
  checkout: string,
  signal: AbortSignal,
  args: string[],
  limit = outputLimit,
) {
  signal.throwIfAborted();
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  const child = Bun.spawn(["git", "--literal-pathspecs", ...args], {
    cwd: checkout,
    env: inspectionEnv,
    detached: true,
    stdin: "ignore",
    stderr: "ignore",
    stdout: "pipe",
  });
  const done = waitForProcessGroup(child, timeout);
  const decoder = new TextDecoder();
  const reader = child.stdout.getReader();
  let output = "";
  let remaining = limit;
  let truncated = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.length > remaining) {
        output += decoder.decode(value.subarray(0, remaining), {
          stream: true,
        });
        truncated = true;
        await reader.cancel();
        break;
      }
      remaining -= value.length;
      output += decoder.decode(value, { stream: true });
    }
    output += decoder.decode();
  } finally {
    reader.releaseLock();
  }
  const code = await done;
  timeout.throwIfAborted();
  return { code, output, truncated };
}

const isRelativePath = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= 1_024 &&
  (!value ||
    value
      .split("/")
      .every(
        (part) =>
          part && part !== "." && part !== ".." && !/[\p{Cc}\\]/u.test(part),
      ));

export async function inspectRepository(
  { checkout, revision }: Inspection,
  name: string,
  args: unknown,
  signal: AbortSignal,
) {
  if (!args || typeof args !== "object")
    throw new Error("Invalid inspection arguments.");
  const { path = "", startLine = 1, text } = args as Record<string, unknown>;
  if (!isRelativePath(path))
    throw new Error("Enter a repository-relative path.");
  const commit = revision.commit;
  if (name === "read_file") {
    if (
      !path ||
      typeof startLine !== "number" ||
      !Number.isSafeInteger(startLine) ||
      startLine < 1
    )
      throw new Error("Enter a file path and a valid starting line.");
    const result = await inspectGit(
      checkout,
      signal,
      ["cat-file", "blob", `${commit}:${path}`],
      sourceLimit,
    );
    if (result.truncated)
      throw new Error(
        "The file is too large to display. Search it for the relevant text.",
      );
    if (result.code || result.output.includes("\0"))
      throw new Error("Could not read a tracked text file at that path.");
    const lines = result.output.split("\n");
    const end = Math.min(startLine - 1 + 160, lines.length);
    const excerpt = lines
      .slice(startLine - 1, end)
      .map((line, i) => `${startLine + i}: ${line}`)
      .join("\n");
    return (
      excerpt.slice(0, outputLimit) +
      (end < lines.length ? `\nContinue from line ${end + 1}.` : "")
    );
  }
  if (name !== "list_files" && name !== "search_repository")
    throw new Error("Unknown repository tool.");
  if (
    name === "search_repository" &&
    (typeof text !== "string" ||
      !text ||
      /[\r\n\0]/u.test(text) ||
      text.length > 500)
  )
    throw new Error("Enter a single line of literal text.");
  const argsForGit =
    name === "list_files"
      ? ["ls-tree", "--name-only", path ? `${commit}:${path}` : commit]
      : [
          "grep",
          "--no-textconv",
          "-n",
          "-I",
          "-F",
          "-m",
          "15",
          "-e",
          String(text),
          commit,
          "--",
          ...(path ? [path] : []),
        ];
  const result = await inspectGit(checkout, signal, argsForGit);
  if (
    result.code &&
    !result.truncated &&
    !(name === "search_repository" && result.code === 1)
  )
    throw new Error("Could not inspect that path.");
  return (
    (result.output || "No matches.") +
    (result.truncated
      ? "\nOutput truncated. Narrow the path or search text."
      : "")
  );
}
