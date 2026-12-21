import { mkdtemp, open, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { GitSha } from "./git.ts";
import { Schema } from "effect";
import { bunExecutable, waitForProcessGroup } from "./processes.ts";
import {
  projectScriptArgs,
  projectScripts,
  requireDeployScript,
  scriptsFromManifest,
} from "./project-scripts.ts";
import type { PublishQueue } from "./publish-queue.ts";
import type { WorkflowResult } from "./workflow-client.ts";
import type { DeliveryCheck } from "../../apps/web/src/task-run-contract.ts";

const publishTimeoutMs = 15 * 60_000;
const maxBaseAdvances = 2;
const statusArgs = [
  "status",
  "--porcelain",
  "--untracked-files=all",
  "--ignore-submodules=none",
];

export const commandEnv = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TMPDIR: process.env.TMPDIR,
  LANG: process.env.LANG,
};

export const gitEnv = {
  LC_ALL: "C",
  GIT_TERMINAL_PROMPT: "0",
  SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK,
  GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL,
};

type CommandResult = { exitCode: number; stdout: string; stderr: string };

export async function captureCommand(
  args: string[],
  cwd: string,
  signal: AbortSignal,
  env: Record<string, string | undefined> = commandEnv,
  outputLimit?: number,
): Promise<CommandResult> {
  signal.throwIfAborted();
  const child = Bun.spawn(args, {
    cwd,
    detached: true,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  // Keep draining both pipes even when a chat command exceeds its output budget.
  const read = async (stream: ReadableStream<Uint8Array>) => {
    if (outputLimit === undefined) return new Response(stream).text();
    let text = "";
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      if (text.length <= outputLimit)
        text += decoder.decode(chunk, { stream: true });
    }
    text += decoder.decode();
    return text.length > outputLimit
      ? text.slice(0, outputLimit) + "\nOutput truncated."
      : text;
  };
  const [exitCode, stdout, stderr] = await Promise.all([
    waitForProcessGroup(child, signal),
    read(child.stdout),
    read(child.stderr),
  ]);
  return { exitCode, stdout: stdout.trim(), stderr: stderr.trim() };
}

function requireSuccess(command: string, result: CommandResult) {
  if (result.exitCode !== 0)
    throw new Error(
      `${command} failed (exit ${result.exitCode}). ${result.stderr}`.trim(),
    );
  return result.stdout;
}

const failure = (message: string, exitCode = 1): WorkflowResult => ({
  exitCode,
  message,
});
const success = (message: string): WorkflowResult => ({ exitCode: 0, message });

export async function remoteBranchHead(
  cwd: string,
  remote: string,
  branch: string,
  signal: AbortSignal,
) {
  const ref = `refs/heads/${branch}`;
  const refs = requireSuccess(
    "Read remote branch",
    await captureCommand(
      ["git", "ls-remote", "--refs", "--", remote, ref],
      cwd,
      signal,
      {
        ...commandEnv,
        ...gitEnv,
      },
    ),
  );
  const [commit, name] = refs.split("\t");
  return name === ref ? Schema.decodeUnknownSync(GitSha)(commit) : undefined;
}

export async function remoteBranchMatches(
  cwd: string,
  remote: string,
  branch: string,
  sha: string,
  signal: AbortSignal,
) {
  return (await remoteBranchHead(cwd, remote, branch, signal)) === sha;
}

async function failureDetails(
  log: Awaited<ReturnType<typeof open>>,
  from: number,
) {
  const end = (await log.stat()).size;
  const size = Math.min(end - from, 8_000);
  const buffer = Buffer.alloc(size);
  await log.read(buffer, 0, size, end - size);
  return buffer
    .toString()
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .trim();
}

export function createWorkflow(options: {
  repo: string;
  mirror: string;
  run: string;
  sandbox: string[];
  env: Record<string, string | undefined>;
  signal: AbortSignal;
  queue: PublishQueue;
  baseBranch?: string;
  reviewBranch?: string;
  scriptedDeployment?: boolean;
  approvedRelease?: "review" | "deploy" | undefined;
  slotTimeoutMs?: number;
  waiting: () => Promise<void>;
  publishing: () => Promise<void>;
  waitForProduction?: (sha: string, signal: AbortSignal) => Promise<void>;
  checking: (sha: string) => Promise<void>;
  working: (
    sha: string,
    result: WorkflowResult,
    checks: readonly DeliveryCheck[],
  ) => Promise<void>;
  preparePush: (
    sha: string,
    summary: string | undefined,
  ) => Promise<(track: boolean) => Promise<void>>;
  trackPush: (
    sha: string,
    summary: string | undefined,
    accepted: boolean,
    detail: string,
  ) => Promise<void>;
}) {
  const { repo, mirror, run, sandbox, env, queue } = options;
  const baseBranch = options.baseBranch ?? "main";
  const baseRef = `refs/heads/${baseBranch}`;
  const reviewBranch = options.reviewBranch;
  const targetBranch = reviewBranch ?? baseBranch;
  const targetRef = `refs/heads/${targetBranch}`;
  const stopped = new AbortController();
  const signal = AbortSignal.any([options.signal, stopped.signal]);
  const localGitEnv = {
    ...commandEnv,
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
  };
  const logPath = join(run, "verify.log");
  let verified: string | undefined;
  let pendingActivity:
    | { sha: string; result: WorkflowResult; checks: readonly DeliveryCheck[] }
    | undefined;
  let ended: string | undefined;
  let active: Promise<WorkflowResult> | undefined;
  let slot: ReturnType<PublishQueue["request"]> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let deadlineAt = 0;
  let fetched = false;
  let baseAdvances = 0;

  const startDeadline = (remaining: number) => {
    deadlineAt = performance.now() + remaining;
    deadline = setTimeout(() => {
      stopped.abort(
        new Error("The runner timed out holding the publish slot."),
      );
    }, remaining);
  };

  const releaseSlot = () => {
    clearTimeout(deadline);
    slot?.release();
    slot = undefined;
  };
  const abort = () => {
    if (!active) releaseSlot();
  };
  signal.addEventListener("abort", abort, { once: true });

  const git = async (args: string[], cwd = mirror) =>
    requireSuccess(
      `git ${args[0]}`,
      await captureCommand(["git", ...args], cwd, signal, localGitEnv),
    );
  const remoteGit = (args: string[], commandSignal = signal) =>
    captureCommand(["git", ...args], mirror, commandSignal, {
      ...commandEnv,
      ...gitEnv,
    });
  const sandboxGit = async (args: string[], cwd = repo) =>
    requireSuccess(
      `git ${args[0]}`,
      await captureCommand(
        [
          ...sandbox,
          "git",
          "--no-optional-locks",
          "-c",
          "core.fsmonitor=false",
          ...args,
        ],
        cwd,
        signal,
        env,
      ),
    );
  const cleanHead = async () => {
    const gitDir = await sandboxGit(["rev-parse", "--absolute-git-dir"]);
    for (const operation of [
      "rebase-merge",
      "rebase-apply",
      "sequencer",
      "MERGE_HEAD",
      "CHERRY_PICK_HEAD",
      "REVERT_HEAD",
    ]) {
      const inProgress = await stat(join(gitDir, operation)).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        },
      );
      if (inProgress)
        throw new Error(
          "A Git operation is in progress. Finish it before continuing.",
        );
    }
    if (await sandboxGit(statusArgs))
      throw new Error(
        "The checkout has uncommitted changes. Commit the candidate first.",
      );
    return Schema.decodeUnknownSync(GitSha)(
      await sandboxGit(["rev-parse", "HEAD"]),
    );
  };

  const refreshMirror = (commandSignal = signal) =>
    remoteGit(
      [
        "fetch",
        "--no-tags",
        "--no-recurse-submodules",
        "origin",
        `${baseRef}:${baseRef}`,
      ],
      commandSignal,
    );

  const fetchBase = async () => {
    if (!slot) {
      const sha = await cleanHead();
      if (sha === (await git(["rev-parse", baseRef])))
        return failure(
          "Commit the candidate before requesting the publish slot.",
        );
      slot = queue.request();
      try {
        if (slot.waiting) await options.waiting();
        await slot.enter(signal);
        startDeadline(options.slotTimeoutMs ?? publishTimeoutMs);
        await options.publishing();
      } catch (error) {
        releaseSlot();
        throw error;
      }
    }
    fetched = false;
    verified = undefined;
    try {
      requireSuccess("Fetch", await refreshMirror());
    } catch (error) {
      ended = signal.aborted ? undefined : String(error);
      throw error;
    }
    signal.throwIfAborted();
    fetched = true;
    return success(
      `Fetched ${baseBranch} at ${await git(["rev-parse", baseRef])}. Run git fetch origin in the checkout.`,
    );
  };

  const checkSnapshot = async (
    sha: string,
    candidate: string,
    checks: DeliveryCheck[],
  ) => {
    // A separate checkout keeps edits during verification from affecting the suite.
    const snapshot = await mkdtemp(join(run, "verify-"));
    try {
      await git(["init", "--quiet"], snapshot);
      await git(["fetch", "--no-tags", mirror, candidate], snapshot);
      await git(
        [
          "-c",
          "core.hooksPath=/dev/null",
          "checkout",
          "--quiet",
          "--detach",
          sha,
        ],
        snapshot,
      );
      const log = await open(logPath, "a+", 0o600);
      try {
        const scripts = await projectScripts(snapshot);
        if (
          options.approvedRelease &&
          options.approvedRelease !== (scripts.deploy ? "deploy" : "review")
        )
          return failure(
            "The candidate changes the approved release mode. Request a new decision.",
          );
        if (options.scriptedDeployment) requireDeployScript(scripts);
        for (const script of [scripts.setup, scripts.verify]) {
          if (!script) continue;
          const command = `bun run ${script}`;
          await log.write(`\n[${sha}] ${command}\n`);
          const from = (await log.stat()).size;
          signal.throwIfAborted();
          const child = Bun.spawn(
            [...sandbox, bunExecutable(), ...projectScriptArgs(script)],
            {
              cwd: snapshot,
              env,
              detached: true,
              stdin: "ignore",
              stdout: log.fd,
              stderr: log.fd,
            },
          );
          const exitCode = await waitForProcessGroup(child, signal);
          checks.push({
            name: command,
            result: exitCode === 0 ? "passed" : "failed",
            candidateCommit: sha,
          });
          if (exitCode !== 0)
            return failure(
              `${command} failed (exit ${exitCode}).\n${await failureDetails(log, from)}\nFull output: ${logPath}`,
              exitCode,
            );
        }
      } finally {
        await log.close();
      }
      const clean = !(
        (await sandboxGit(["rev-parse", "HEAD"], snapshot)) !== sha ||
        (await sandboxGit(statusArgs, snapshot))
      );
      checks.push({
        name: "Clean candidate checkout",
        result: clean ? "passed" : "failed",
        candidateCommit: sha,
      });
      if (!clean)
        return failure(
          `Verification changed the candidate checkout. Full output: ${logPath}`,
        );
      verified = sha;
      return success(`Verified ${sha}.`);
    } finally {
      await rm(snapshot, { recursive: true, force: true });
    }
  };

  const verify = async () => {
    if (!fetched)
      return failure(
        `Run Fetch and rebase onto origin/${baseBranch} before Verify.`,
      );
    const sha = await cleanHead();
    const upstream = await git(["rev-parse", baseRef]);
    const candidate = `refs/orumai/candidates/${sha}`;
    // Copy the commit without credentials.
    await git([
      "fetch",
      "--no-tags",
      "--no-recurse-submodules",
      repo,
      `${sha}:${candidate}`,
    ]);
    if (sha === upstream || !(await isAncestor(upstream, sha)))
      return failure(
        `Verify requires a candidate rebased onto the freshly fetched ${baseBranch}.`,
      );
    if (pendingActivity) {
      await options.working(
        pendingActivity.sha,
        pendingActivity.result,
        pendingActivity.checks,
      );
      pendingActivity = undefined;
    }
    if (verified === sha) return success(`Verified ${sha} (cached).`);
    await options.checking(sha);
    const checks: DeliveryCheck[] = [];
    const result = await checkSnapshot(sha, candidate, checks).catch(
      (error: unknown) =>
        failure(error instanceof Error ? error.message : String(error)),
    );
    pendingActivity = { sha, result, checks };
    await options.working(sha, result, checks);
    pendingActivity = undefined;
    return result;
  };

  const isAncestor = async (
    ancestor: string,
    sha: string,
    commandSignal = signal,
  ) => {
    const result = await captureCommand(
      ["git", "merge-base", "--is-ancestor", ancestor, sha],
      mirror,
      commandSignal,
      localGitEnv,
    );
    if (result.exitCode === 1) return false;
    requireSuccess("git merge-base", result);
    return true;
  };

  const reconcile = async (sha: string) => {
    // The slot stays held until a fresh remote read settles the push.
    const probe = AbortSignal.timeout(30_000);
    if (reviewBranch)
      return remoteBranchMatches(mirror, "origin", reviewBranch, sha, probe);
    requireSuccess("Push reconciliation fetch", await refreshMirror(probe));
    const head = requireSuccess(
      "git rev-parse",
      await captureCommand(
        ["git", "rev-parse", baseRef],
        mirror,
        probe,
        localGitEnv,
      ),
    );
    return isAncestor(sha, head, probe);
  };

  const publish = async (summary: string | undefined) => {
    const sha = await cleanHead();
    if (!fetched || verified !== sha)
      return failure(
        `HEAD ${sha} has no successful verification. Run Verify before publishing.`,
      );
    const upstream = await git(["rev-parse", baseRef]);
    if (sha === upstream)
      return failure(
        `HEAD matches ${baseBranch}. Commit the task changes before publishing.`,
      );
    if (options.scriptedDeployment || options.approvedRelease) {
      const upstreamScripts = scriptsFromManifest(
        JSON.parse(await git(["show", `${upstream}:package.json`])),
      );
      if (
        options.approvedRelease &&
        (options.approvedRelease !==
          (upstreamScripts.deploy ? "deploy" : "review") ||
          options.approvedRelease !== (reviewBranch ? "review" : "deploy"))
      )
        return failure(
          "The approved release mode no longer matches the publication target.",
        );
      if (options.scriptedDeployment && !upstreamScripts.deploy)
        return failure(
          `origin/${baseBranch} removed orumai:deploy. Restart the task so it can publish for review.`,
        );
    }
    // Time spent waiting for a production release is outside the verification
    // budget, including when the preceding release needs a repair.
    const remaining = Math.max(0, deadlineAt - performance.now());
    clearTimeout(deadline);
    try {
      await options.waitForProduction?.(upstream, signal);
    } finally {
      if (!signal.aborted) startDeadline(remaining);
    }
    queue.assertAvailable();
    if ((await cleanHead()) !== sha)
      return failure(
        "HEAD changed before publishing. Verify the current commit.",
      );
    const release = await options.preparePush(sha, summary);
    try {
      signal.throwIfAborted();
      if ((await cleanHead()) !== sha)
        throw new Error(
          "HEAD changed before pushing. Verify the current commit.",
        );
    } catch (error) {
      await release(false);
      throw error;
    }
    let accepted = false;
    let detail: string;
    let rejection: WorkflowResult | undefined;
    try {
      const result = await remoteGit([
        "push",
        "--porcelain",
        "--no-verify",
        "--no-follow-tags",
        "--recurse-submodules=no",
        ...(reviewBranch ? [`--force-with-lease=${targetRef}:`] : []),
        "origin",
        `${sha}:${targetRef}`,
      ]);
      const status = result.stdout.split("\n").find((line) => {
        const [, refs] = line.split("\t");
        return refs?.endsWith(`:${targetRef}`);
      });
      if (status && /^!\t[^\t]+\t\[(?:remote )?rejected\]/.test(status)) {
        const advanced =
          /\((fetch first|non-fast-forward|failed to update ref)\)/.test(
            status,
          );
        if (!reviewBranch && advanced && ++baseAdvances <= maxBaseAdvances) {
          fetched = false;
          verified = undefined;
          rejection = failure(
            `Push rejected. Fetch, rebase onto origin/${baseBranch}, and verify again.\n${status}`,
          );
        } else {
          ended =
            !reviewBranch && advanced
              ? `${baseBranch} kept advancing. Stopped after ${maxBaseAdvances} publish retries.`
              : `Push rejected. ${status} ${result.stderr}`.trim();
          rejection = failure(ended);
        }
      }
      accepted = result.exitCode === 0 || /^[ =*]\t/.test(status ?? "");
      detail = [status, result.stderr].filter(Boolean).join("\n");
    } catch (error) {
      detail = error instanceof Error ? error.message : String(error);
    }
    if (rejection) {
      await release(false);
      return rejection;
    }
    if (!accepted) {
      let reconciled = false;
      try {
        accepted = await reconcile(sha);
        reconciled = true;
      } catch (error) {
        detail = [detail, String(error)].filter(Boolean).join("\n");
        queue.block(
          `Publishing is paused because the runner could not reconcile the push of ${sha}. Check origin/${targetBranch} and restart the runner.`,
        );
      }
      if (!accepted && reconciled) {
        await release(false);
        ended =
          `origin/${targetBranch} does not contain ${sha} after the push. ${detail}`.trim();
        return failure(ended);
      }
    }
    const tracking = reviewBranch ? "the review branch" : "deployment";
    ended = `The runner is already tracking ${tracking}.`;
    try {
      await options.trackPush(sha, summary, accepted, detail);
    } finally {
      await release(true);
    }
    return accepted
      ? success(`Published ${sha}. The runner is tracking ${tracking}.`)
      : failure(
          `Push acceptance is uncertain for ${sha}. The runner is tracking ${tracking}.\n${detail}`,
        );
  };

  return {
    async dispatch(command: string, summary?: string) {
      if (ended) return failure(ended);
      if (signal.aborted)
        return failure(
          signal.reason instanceof Error
            ? signal.reason.message
            : "The task runner session has ended.",
        );
      if (active) return failure("Another workflow command is running.");
      const operation =
        command === "fetch"
          ? fetchBase
          : command === "verify"
            ? verify
            : command === "publish"
              ? () => publish(summary)
              : undefined;
      if (!operation) return failure("Unknown workflow command.");
      active = operation().catch((error: unknown) =>
        failure(error instanceof Error ? error.message : String(error)),
      );
      try {
        const result = await active;
        if (signal.aborted && !ended)
          return failure(
            signal.reason instanceof Error
              ? signal.reason.message
              : "The task runner session has ended.",
          );
        return result;
      } finally {
        active = undefined;
        if (ended || signal.aborted) releaseSlot();
      }
    },
    async close() {
      stopped.abort(new Error("The task runner session has ended."));
      await active;
      releaseSlot();
    },
  };
}

export async function withWorkflowServer<T>(
  workflow: ReturnType<typeof createWorkflow>,
  use: (env: Record<string, string>) => Promise<T>,
) {
  const session = crypto.randomUUID();
  let accepting = true;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    maxRequestBodySize: 8_000,
    idleTimeout: 0,
    async fetch(request) {
      if (
        request.method !== "POST" ||
        request.headers.get("authorization") !== `Bearer ${session}`
      )
        return new Response(null, { status: 404 });
      const command = new URL(request.url).pathname.slice(1);
      const summary = (await request.text()).trim();
      if (!accepting)
        return Response.json(failure("The task runner session has ended."));
      if (summary.length > 2_000 || (summary && command !== "publish"))
        return Response.json(
          failure("Only Publish accepts a summary, up to 2,000 characters."),
        );
      return Response.json(
        await workflow.dispatch(command, summary || undefined),
      );
    },
  });
  try {
    return await use({
      ORUMAI_WORKFLOW_URL: server.url.href,
      ORUMAI_WORKFLOW_SESSION: session,
    });
  } finally {
    // Stop accepting commands before waiting for a request that outlived Codex.
    accepting = false;
    const closed = server.stop(true);
    await workflow.close();
    await closed;
  }
}
