import { existsSync } from "node:fs";
import { expect, it } from "@effect/vitest";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { priorChat } from "./project-chat-codex.ts";
import {
  projectChatCheckout,
  projectChatTool,
} from "./project-chat-repository.ts";
import { previewFor } from "./run-preview.ts";
import { previewSessions } from "./preview.ts";
import { listenForPreviews } from "./preview-proxy.ts";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "oru-chat-test-"));
  const remote = join(root, "origin");
  await mkdir(remote);
  const git = (...args: string[]) => {
    const child = Bun.spawnSync(
      [
        "git",
        "-c",
        "user.name=Oru",
        "-c",
        "user.email=oru@localhost",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      {
        cwd: remote,
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
        },
      },
    );
    if (child.exitCode) throw new Error(child.stderr.toString());
  };
  git("init", "--quiet", "--template=", "-b", "main");
  await writeFile(
    join(remote, "package.json"),
    JSON.stringify({ scripts: { "orumai:session": "bun server.ts" } }),
  );
  await writeFile(
    join(remote, "server.ts"),
    `
 const server=Bun.serve({hostname:"127.0.0.1",port:0,async fetch(req){
 return Response.json({pid:process.pid,title:await Bun.file("title").text()});
 }});
 console.log(JSON.stringify({type:"ready",version:1,env:{ORUMAI_SESSION_URL:server.url.origin}}));
 await Bun.stdin.text();
 await server.stop(true);`,
  );
  await writeFile(join(remote, "title"), "one\none\ntwo\n");
  await symlink(root, join(remote, "link"));
  git("add", ".");
  git("commit", "-m", "base");
  const signal = AbortSignal.timeout(25_000);
  const claim = {
    sessionId: crypto.randomUUID(),
    leaseId: crypto.randomUUID(),
    sequence: 1,
    previousSequence: null,
    revision: null,
    body: "update",
    project: {
      id: crypto.randomUUID(),
      name: "Test",
      baseBranch: "main",
      repositoryUrl: "https://github.com/test/one",
    },
  };
  const workspace = await projectChatCheckout(root, claim, remote, signal);
  return {
    workspace,
    claim,
    signal,
    remote,
    root,
    async [Symbol.asyncDispose]() {
      await rm(root, { recursive: true, force: true });
    },
  };
}

it("keeps a writable private draft across turns while Refresh starts from the original branch", async () => {
  await using f = await fixture();
  const { workspace, claim, signal, root, remote } = f;
  const tool = (name: string, args: unknown) =>
    projectChatTool(workspace, name, args, signal);
  await tool("edit_file", { path: "title", oldText: "two", newText: "three" });
  await tool("create_file", { path: "src/new file.ts", content: "demo" });
  expect(await tool("list_files", { path: "src" })).toContain("new file.ts");
  expect(await tool("search_repository", { text: "three" })).toContain(
    "title:3:three",
  );
  expect(await tool("draft_diff", {})).toContain("+demo");
  const next = await projectChatCheckout(
    root,
    { ...claim, previousSequence: 1, revision: workspace.revision },
    remote,
    signal,
  );
  expect(next.draft).toBe(workspace.draft);
  expect(
    await projectChatTool(next, "read_file", { path: "title" }, signal),
  ).toContain("3: three");
  await projectChatTool(
    next,
    "delete_file",
    { path: "src/new file.ts" },
    signal,
  );
  expect(await projectChatTool(next, "draft_diff", {}, signal)).not.toContain(
    "+demo",
  );
  const refresh = await projectChatCheckout(
    root,
    { ...claim, sessionId: crypto.randomUUID() },
    remote,
    signal,
  );
  expect(refresh.draft).toBe(workspace.revision.commit);
  expect(await readFile(join(remote, "title"), "utf8")).toBe("one\none\ntwo\n");
  expect(await readFile(join(next.checkout, "title"), "utf8")).toBe(
    "one\none\nthree\n",
  );
}, 15000);

it("rejects traversal, symlinks, overwrites, ambiguous edits and cancelled writes", async () => {
  await using f = await fixture();
  const { workspace, signal } = f;
  for (const path of [
    "../outside",
    "/outside",
    ".GiT/config",
    "dir/.git/config",
    "title",
    "link",
    "link/escaped",
    "title/nested",
  ]) {
    await expect(
      projectChatTool(
        workspace,
        "create_file",
        { path, content: "bad" },
        signal,
      ),
      path,
    ).rejects.toThrow();
  }
  await expect(
    projectChatTool(
      workspace,
      "edit_file",
      { path: "title", oldText: "one", newText: "bad" },
      signal,
    ),
  ).rejects.toThrow(/exactly once/);
  await expect(
    projectChatTool(workspace, "delete_file", { path: "link" }, signal),
  ).rejects.toThrow();
  await expect(
    projectChatTool(
      workspace,
      "delete_file",
      { path: "title" },
      AbortSignal.abort(),
    ),
  ).rejects.toThrow();
  expect(await Bun.file(join(f.root, "escaped")).exists()).toBe(false);
  expect(workspace.draft).toBe(workspace.revision.commit);
}, 15000);

it("updates an open chat server before the next request and cold starts from the saved draft", async () => {
  await using f = await fixture();
  const { root, workspace, signal } = f;
  await writeFile(
    join(root, "access.json"),
    JSON.stringify({
      domain: "preview.example",
      repositories: { "test/one": "one" },
    }),
  );
  const chat = (await previewFor("test/one", "chat", root))!;
  const publish = (sha: string) => chat.pin(workspace.checkout, sha);
  await publish(workspace.draft);
  const host = new URL(chat.url).host;
  const sessions = previewSessions({
    root,
    previewHome: root,
    idleMs: 2500,
    sandbox: () => [],
  });
  const proxy = await listenForPreviews(
    new Map([["one.preview.example", f.remote]]),
    0,
    sessions.acquire,
    { domain: "preview.example", authorized: async () => true },
  );
  const visit = async () => {
    const response = await fetch("http://127.0.0.1:" + proxy.port + "/deep", {
      headers: { host, "x-forwarded-proto": "https" },
      signal,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-oru-commit")).toBe(workspace.draft);
    return (await response.json()) as { pid: number; title: string };
  };
  try {
    const before = await visit();
    await projectChatTool(
      workspace,
      "edit_file",
      { path: "title", oldText: "two", newText: "live" },
      signal,
      publish,
    );
    const file = join(root, host, "checkout", "title");
    await expect
      .poll(() => readFile(file, "utf8"), { timeout: 4000 })
      .toContain("live");
    expect(await visit()).toEqual({
      pid: before.pid,
      title: "one\none\nlive\n",
    });
    await expect.poll(() => existsSync(file), { timeout: 6500 }).toBe(false);
    const after = await visit();
    expect(after.pid).not.toBe(before.pid);
    expect(after.title).toBe("one\none\nlive\n");
    // A new navigation can beat the background watcher. It must wait for
    // the saved revision and reuse the same dev server.
    await projectChatTool(
      workspace,
      "edit_file",
      { path: "title", oldText: "live", newText: "next" },
      signal,
      publish,
    );
    const updates = await Promise.all([visit(), visit()]);
    expect(updates).toEqual(
      [0, 1].map(() => ({ pid: after.pid, title: "one\none\nnext\n" })),
    );
    await projectChatTool(
      workspace,
      "edit_file",
      {
        path: "package.json",
        oldText: '"scripts"',
        newText: '"private":true,"scripts"',
      },
      signal,
      publish,
    );
    const restarted = await visit();
    expect(restarted.pid).not.toBe(after.pid);
    expect(restarted.title).toBe("one\none\nnext\n");
  } finally {
    proxy.close();
    await sessions.close();
  }
}, 18000);

it("migrates only visible messages through the acknowledged read-only turn", () => {
  expect(
    priorChat(
      [
        {
          id: "1",
          items: [
            { type: "userMessage", content: [{ type: "text", text: "hello" }] },
            { type: "agentMessage", text: "thinking", phase: "commentary" },
            { type: "agentMessage", text: "hi" },
          ],
        },
        { id: "2", items: [{ type: "agentMessage", text: "discard" }] },
      ],
      "1",
    ),
  ).toBe("User: hello\nOru: hi");
});
