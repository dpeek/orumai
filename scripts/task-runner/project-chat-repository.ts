import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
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
const draftBranch = "orumai-chat";
const git = async (
  args: string[],
  directory: string,
  signal: AbortSignal,
  index?: string,
) => {
  const result = await captureCommand(
    ["git", "-c", "core.hooksPath=/dev/null", ...args],
    directory,
    signal,
    args[0] === "fetch"
      ? { ...commandEnv, ...gitEnv }
      : {
          ...commandEnv,
          ...isolatedGitConfig,
          ...(index && { GIT_INDEX_FILE: index }),
        },
  );
  signal.throwIfAborted();
  if (result.exitCode !== 0)
    throw new Error(`Repository Git operation failed (${args[0]}).`);
  return result.stdout;
};

// Fetch only a published branch. Planning inspects Git objects directly, so it
// can skip both the checkout and the full history needed by editable drafts.
export async function fetchProjectBase(
  checkout: string,
  branch: string,
  remote: string,
  signal: AbortSignal,
  shallow = false,
) {
  await mkdir(checkout, { mode: 0o700 });
  await git(["init", "--quiet", "--template="], checkout, signal);
  await git(
    [
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-recurse-submodules",
      ...(shallow ? ["--depth=1"] : []),
      "--",
      remote,
      `refs/heads/${branch}`,
    ],
    checkout,
    signal,
  );
  const commit = Schema.decodeUnknownSync(GitSha)(
    await git(["rev-parse", "FETCH_HEAD"], checkout, signal),
  );
  return { branch, commit };
}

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
      return saved;
    }
    if (claim.revision || claim.previousSequence !== null)
      throw new Error(
        "The project chat checkout is unavailable. Refresh the repository to start a new session.",
      );
    await rm(checkout, { recursive: true, force: true });
    const { commit: fetched } = await fetchProjectBase(
      checkout,
      branch,
      remote,
      signal,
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
  const draft = Schema.decodeUnknownSync(GitSha)(
    await git(["rev-parse", "HEAD"], checkout, signal),
  );
  if (draft !== sha) {
    if (
      (await git(["branch", "--show-current"], checkout, signal)) !==
        draftBranch ||
      (await git(["merge-base", sha, draft], checkout, signal)) !== sha
    )
      throw new Error("The project chat checkout changed.");
  }
  return {
    draft,
    directory: await realpath(directory),
    checkout: await realpath(checkout),
    revision: { branch, commit: sha } satisfies Revision,
    repository: githubRepository(repositoryUrl),
    projectId: claim.project.id,
  };
}

type Inspection = { checkout: string; revision: Revision; draft?: string };
const field = (description: string) => ({ type: "string", description });
export const tool = (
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
export const inspectionTools = [
  tool(
    "list_files",
    "List tracked files and directories at the given path in the current repository revision.",
    { path: pathField },
    [],
  ),
  tool(
    "read_file",
    "Read a tracked text file in the current repository revision. Use startLine to continue a long file.",
    {
      path: pathField,
      startLine: { type: "integer", minimum: 1 },
    },
    ["path"],
  ),
  tool(
    "search_repository",
    "Find literal, case-sensitive text in tracked files in the current repository revision.",
    {
      text: field("Literal text to find"),
      path: pathField,
    },
    ["text"],
  ),
];
export const repositoryTools = [
  ...inspectionTools,
  tool(
    "edit_file",
    "Replace one unique, exact occurrence of oldText in a draft text file. Include enough context for a unique match.",
    {
      path: pathField,
      oldText: field("Existing text"),
      newText: field("Replacement text"),
    },
    ["path", "oldText", "newText"],
  ),
  tool(
    "create_file",
    "Create a new text file in the draft, including any missing parent directories.",
    { path: pathField, content: field("Full file contents") },
    ["path", "content"],
  ),
  tool(
    "delete_file",
    "Delete an existing regular file from the draft.",
    { path: pathField },
    ["path"],
  ),
  tool(
    "draft_diff",
    "Show the draft changes since the pinned base commit, optionally for one path.",
    { path: pathField },
    [],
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

// Read the manifest at the exact published commit without checking out files
// or executing any of the project's scripts in a planning turn.
export async function publishedManifest(
  checkout: string,
  revision: Revision,
  signal: AbortSignal,
): Promise<unknown> {
  const result = await inspectGit(
    checkout,
    signal,
    ["cat-file", "blob", `${revision.commit}:package.json`],
    sourceLimit,
  );
  if (result.code || result.truncated)
    throw new Error("Cannot read the published package.json.");
  return JSON.parse(result.output);
}

export async function inspectRepository(
  { checkout, revision, draft }: Inspection,
  name: string,
  args: unknown,
  signal: AbortSignal,
) {
  if (!args || typeof args !== "object")
    throw new Error("Invalid inspection arguments.");
  const { path = "", startLine = 1, text } = args as Record<string, unknown>;
  if (!isRelativePath(path))
    throw new Error("Enter a repository-relative path.");
  const commit = draft ?? revision.commit;
  if (name === "draft_diff") {
    const result = await inspectGit(checkout, signal, [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      revision.commit,
      commit,
      "--",
      ...(path ? [path] : []),
    ]);
    if (result.code && !result.truncated)
      throw new Error("Could not read the draft changes.");
    return (
      (result.output || "No changes.") +
      (result.truncated ? "\nDiff truncated. Narrow the path." : "")
    );
  }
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

type Workspace = Awaited<ReturnType<typeof projectChatCheckout>>;

// Only Git materializes user-selected paths. Build a tree in a temporary
// index first, so failed edits cannot leave partial files in the checkout.
export async function projectChatTool(
  workspace: Workspace,
  name: string,
  args: unknown,
  signal: AbortSignal,
  publishDraft?: (sha: string) => Promise<void>,
) {
  if (!["edit_file", "create_file", "delete_file"].includes(name))
    return inspectRepository(workspace, name, args, signal);
  if (!args || typeof args !== "object")
    throw new Error("Invalid file arguments.");
  const { path, oldText, newText, content } = args as Record<string, unknown>;
  if (
    !isRelativePath(path) ||
    !path ||
    path.split("/").some((part) => part.toLowerCase() === ".git")
  )
    throw new Error("Enter a repository-relative file path outside .git.");
  const { checkout, directory, draft } = workspace;
  const call = (args: string[], index?: string) =>
    git(args, checkout, signal, index);
  const entry = await call([
    "--literal-pathspecs",
    "ls-tree",
    draft,
    "--",
    path,
  ]);
  if (name === "create_file" && entry)
    throw new Error("The path already exists.");
  if (name !== "create_file" && !/^100(?:644|755) blob /u.test(entry))
    throw new Error("Choose an existing regular file.");
  let value = content;
  if (name === "edit_file") {
    if (typeof oldText !== "string" || !oldText || typeof newText !== "string")
      throw new Error("Provide non-empty oldText and a replacement.");
    const file = await inspectGit(
      checkout,
      signal,
      ["cat-file", "blob", draft + ":" + path],
      sourceLimit,
    );
    if (file.code || file.truncated || /[\0\uFFFD]/u.test(file.output))
      throw new Error("Choose a UTF-8 text file under 256 KB.");
    const offset = file.output.indexOf(oldText);
    if (offset < 0 || offset !== file.output.lastIndexOf(oldText))
      throw new Error(
        "oldText must match exactly once. Read the draft again and provide unique context.",
      );
    value =
      file.output.slice(0, offset) +
      newText +
      file.output.slice(offset + oldText.length);
  }
  const temporary = await mkdtemp(join(directory, "edit-"));
  try {
    const index = join(temporary, "index");
    await call(["read-tree", draft], index);
    if (name === "delete_file")
      await call(["update-index", "--force-remove", "--", path], index);
    else {
      if (
        typeof value !== "string" ||
        value.includes("\0") ||
        Buffer.byteLength(value) > sourceLimit
      )
        throw new Error("Provide text under 256 KB.");
      const file = join(temporary, "content");
      await writeFile(file, value, { mode: 0o600 });
      const blob = await call([
        "hash-object",
        "-w",
        "--no-filters",
        "--",
        file,
      ]);
      await call(
        [
          "update-index",
          "--add",
          "--cacheinfo",
          entry.slice(0, 6) || "100644",
          blob,
          path,
        ],
        index,
      );
    }
    const tree = await call(["write-tree"], index);
    if (tree === (await call(["rev-parse", draft + "^{tree}"])))
      return "No changes.";
    const sha = await call([
      "-c",
      "user.name=Oru",
      "-c",
      "user.email=oru@localhost",
      "commit-tree",
      tree,
      "-p",
      draft,
      "-m",
      "Project chat draft",
    ]);
    if ((await call(["rev-parse", "HEAD"])) !== draft)
      throw new Error("The draft changed. Reload the chat.");
    signal.throwIfAborted();
    await git(
      ["checkout", "--quiet", "-B", draftBranch, sha],
      checkout,
      AbortSignal.timeout(10000),
    );
    workspace.draft = sha;
    if (publishDraft) {
      try {
        await publishDraft(sha);
      } catch {
        return "Saved the draft, but the preview could not be updated. Tell the user.";
      }
    }
    return "Saved " + path + " in the local draft.";
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
