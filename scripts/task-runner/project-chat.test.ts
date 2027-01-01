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
import { itWithUnixSocket } from "../../packages/devtools/test/unix-socket.ts";
import { relayReplyImages } from "./project-chat-images.ts";
import { chatBrowser, projectChatSession } from "./project-chat-session.ts";
import { priorChat, runProjectChatCodex } from "./project-chat-codex.ts";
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

it("checks a disposable draft with both URLs, syncs edits and stops the service", async () => {
  await using f = await fixture();
  const previewUrl = "https://one--chat.preview.example/";
  const workspace = { ...f.workspace, previewUrl };
  const runner = {
    source: f.remote,
    bunCache: f.root,
    denied: [workspace.directory],
  };
  let url = "";
  {
    await using session = projectChatSession(
      workspace,
      runner,
      f.signal,
      () => [],
    );
    const result = await session.call("run_command", {
      command:
        'touch temporary; echo "$ORUMAI_PREVIEW_URL"; echo "$ORUMAI_SESSION_URL"',
    });
    expect(result.failed).toBe(false);
    const lines = result.text.split("\n");
    expect(lines[1]).toBe(previewUrl);
    url = lines[2]!;
    expect(existsSync(join(workspace.checkout, "temporary"))).toBe(false);
    const noisy = await session.call("run_command", {
      command: `bun -e 'console.log("A".repeat(100000)); console.error("failed"); process.exit(1)'`,
    });
    expect(noisy.failed).toBe(true);
    expect(noisy.text).toContain("Output truncated.\nfailed");
    expect(noisy.text.length).toBeLessThan(13000);
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const outside = join(f.root, "outside.png");
    await writeFile(outside, png);
    await session.call("run_command", {
      command: `printf '%s' '${png.toString("base64")}' | base64 -d > 'nav shot.png'
ln -s '${outside}' shortcut.png
mkfifo pipe.png`,
    });
    const uploads: string[] = [];
    expect(
      await relayReplyImages(
        "Captured [the navigation](nav%20shot.png). ![Outside](shortcut.png) ![Pipe](pipe.png)",
        session.readImage,
        async (image) => {
          expect(image.bytes).toEqual(new Uint8Array(png));
          uploads.push(image.name);
        },
      ),
    ).toBe(
      "Captured the navigation. ![Outside](shortcut.png) ![Pipe](pipe.png)",
    );
    expect(uploads).toEqual(["nav shot.png"]);
    const visit = async () =>
      (await fetch(url)).json() as Promise<{ pid: number; title: string }>;
    const before = await visit();
    await projectChatTool(
      workspace,
      "edit_file",
      { path: "title", oldText: "two", newText: "three" },
      f.signal,
    );
    expect(
      (await session.call("run_command", { command: "cat title" })).text,
    ).toContain("three");
    expect(await visit()).toEqual({
      pid: before.pid,
      title: "one\none\nthree\n",
    });
    await expect(
      session.call("browser", { args: ["sessions"] }),
    ).rejects.toThrow(/no managed browser/);
    await projectChatTool(
      workspace,
      "delete_file",
      { path: "package.json" },
      f.signal,
    );
    expect(
      (await session.call("run_command", { command: "test ! -f temporary" }))
        .failed,
    ).toBe(false);
  }
  await expect(fetch(url)).rejects.toThrow();
}, 15000);

it("recovers from conflicting test writes and closes the local app on stop", async () => {
  await using f = await fixture();
  const stop = new AbortController();
  const sessionSignal = AbortSignal.any([stop.signal, f.signal]);
  await using session = projectChatSession(
    f.workspace,
    { source: f.remote, bunCache: f.root, denied: [f.workspace.directory] },
    sessionSignal,
    () => [],
  );
  await session.call("run_command", { command: "echo temporary > title" });
  await projectChatTool(
    f.workspace,
    "edit_file",
    {
      path: "title",
      oldText: "two",
      newText: "saved",
    },
    f.signal,
  );
  const result = await session.call("run_command", {
    command: 'echo "$ORUMAI_SESSION_URL"; cat title',
  });
  const url = result.text.split("\n")[1]!;
  expect(result.text).toContain("saved");
  expect((await fetch(url)).ok).toBe(true);
  stop.abort();
  await expect(
    session.call("run_command", { command: "true" }),
  ).rejects.toThrow();
  await expect
    .poll(async () =>
      fetch(url).then(
        () => true,
        () => false,
      ),
    )
    .toBe(false);
}, 15000);

itWithUnixSocket("routes chat commands through the requested managed socket and returns screenshot images", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chat-socket-"));
  const socket = join(directory, "member.sock");
  const session = {
    env: { ORUMAI_SESSION_URL: "http://localhost:23456" },
    browsers: [
      { name: "owner", socket: join(directory, "missing.sock") },
      { name: "member", socket },
    ],
    sandbox: [],
    signal: AbortSignal.timeout(5000),
    fixtureLogin: true,
  };
  const server = Bun.serve({
    unix: socket,
    async fetch(request) {
      const { args } = (await request.json()) as { args: string[] };
      return Response.json(
        args[0] === "screenshot"
          ? { code: 0, screenshot: { contents: "abc" } }
          : { code: 0, stdout: args.join(" ") },
      );
    },
  });
  try {
    expect((await chatBrowser(session, { args: ["sessions"] })).text).toContain(
      "owner, member",
    );
    await expect(
      chatBrowser(session, { session: "unknown", args: ["snapshot"] }),
    ).rejects.toThrow(/Available/);
    expect(
      (
        await chatBrowser(session, {
          session: "member",
          args: ["open", "/app"],
        })
      ).text,
    ).toBe("open http://localhost:23456/app");
    expect(
      (await chatBrowser(session, { session: "member", args: ["screenshot"] }))
        .imageUrl,
    ).toBe("data:image/png;base64,abc");
  } finally {
    await server.stop(true);
    await rm(directory, { recursive: true, force: true });
  }
});

it("relays browser capture and assistant image output with a plain-text final reply", async () => {
  await using f = await fixture();
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const dataUrl = `data:image/png;base64,${bytes.toBase64()}`;
  const uploads: string[] = [];
  const replies: object[] = [];
  const workspace = {
    ...f.workspace,
    runner: { source: f.remote, bunCache: f.root, denied: [] },
  };
  const open: NonNullable<Parameters<typeof runProjectChatCodex>[3]> = (
    _,
    __,
    receive,
  ) => ({
    drained: new Promise<never>(() => {}),
    async close() {},
    send() {},
    async request<T>(method: string) {
      if (method === "turn/start") {
        await receive(
          {
            id: 42,
            method: "item/tool/call",
            params: {
              threadId: "thread",
              tool: "browser",
              arguments: {
                session: "member",
                args: ["screenshot"],
              },
            },
          },
          (response) => replies.push(response),
        );
        await receive(
          {
            method: "item/completed",
            params: {
              threadId: "thread",
              item: {
                id: "image",
                type: "agentMessage",
                phase: "commentary",
                text: `![Image][capture]\n\n[capture]: ${dataUrl}`,
              },
            },
          },
          () => {},
        );
        await receive(
          {
            method: "item/completed",
            params: {
              threadId: "thread",
              item: {
                id: "answer",
                type: "agentMessage",
                text: "Captured the primary navigation.",
              },
            },
          },
          () => {},
        );
        await receive(
          {
            method: "turn/completed",
            params: {
              threadId: "thread",
              turn: { id: "turn", status: "completed" },
            },
          },
          () => {},
        );
      }
      return { thread: { id: "thread" }, turn: { id: "turn" } } as T;
    },
  });
  const answer = await runProjectChatCodex(
    workspace,
    { ...f.claim, body: "Capture the primary navigation", imageUrls: [] },
    {
      signal: f.signal,
      stop: f.signal,
      progress() {},
      async upload(image) {
        expect(image.bytes).toEqual(bytes);
        uploads.push(image.name);
      },
    },
    open,
    () => ({
      async call(name, input) {
        expect(name).toBe("browser");
        expect(input).toMatchObject({ args: ["screenshot"] });
        return {
          text: "Screenshot for inspection.",
          imageUrl: dataUrl,
          imageName: "Screenshot.png",
        };
      },
      readImage: async () => null,
      async [Symbol.asyncDispose]() {},
    }),
  );
  expect(answer).toBe("Captured the primary navigation.");
  expect(uploads).toEqual(["Screenshot.png", "Image.png"]);
  expect(replies).toMatchObject([
    {
      id: 42,
      result: {
        contentItems: [
          { type: "inputText" },
          { type: "inputImage", imageUrl: dataUrl },
        ],
      },
    },
  ]);
});

it("upgrades a writable chat once, retains its history and passes the preview on every turn", async () => {
  await using f = await fixture();
  const workspace = {
    ...f.workspace,
    runner: { source: f.remote, bunCache: f.root, denied: [] },
    previewUrl: "https://one--chat.preview.example/",
  };
  await writeFile(
    join(workspace.directory, "checkpoint-1.json"),
    JSON.stringify({
      threadId: "old",
      turnId: "old-turn",
      writable: true,
    }),
  );
  const methods: string[] = [];
  const prompts: string[] = [];
  let tools: string[] = [];
  const open: NonNullable<Parameters<typeof runProjectChatCodex>[3]> = (
    _,
    __,
    receive,
    profile,
  ) => ({
    drained: new Promise<never>(() => {}),
    close: async () => {},
    send() {},
    async request<T>(method: string, params: object) {
      methods.push(method);
      if (method === "thread/read")
        return {
          thread: {
            turns: [
              {
                id: "old-turn",
                items: [{ type: "agentMessage", text: "Earlier reply" }],
              },
            ],
          },
        } as T;
      if (method === "thread/start")
        tools = (
          params as { dynamicTools: { name: string }[] }
        ).dynamicTools.map((tool) => tool.name);
      if (method === "turn/start") {
        expect(profile).toEqual(
          prompts.length === 0
            ? { kind: "chat", model: "gpt-6.2-sol", effort: "medium", serviceTier: "ultrafast" }
            : { kind: "review", model: "gpt-6.3-astra", effort: "high", serviceTier: "priority" },
        );
        prompts.push(JSON.stringify(params));
        await receive(
          {
            method: "item/completed",
            params: {
              threadId: "new",
              item: { id: "i", type: "agentMessage", text: "Done" },
            },
          },
          () => {},
        );
        await receive(
          {
            method: "turn/completed",
            params: {
              threadId: "new",
              turn: { id: "reply", status: "completed" },
            },
          },
          () => {},
        );
      }
      return { thread: { id: "new" }, turn: { id: "reply" } } as T;
    },
  });
  for (const sequence of [2, 3]) {
    expect(
      await runProjectChatCodex(
        workspace,
        {
          sequence,
          previousSequence: sequence - 1,
          body: sequence === 2 ? "Check the page" : "Please review the diff",
          imageUrls: [],
        },
        { signal: f.signal, stop: f.signal, progress() {}, async upload() {} },
        open,
      ),
    ).toBe("Done");
  }
  expect(methods.filter((method) => method.startsWith("thread/"))).toEqual([
    "thread/read",
    "thread/start",
    "thread/resume",
  ]);
  expect(tools).toEqual(
    expect.arrayContaining(["run_command", "browser", "edit_file"]),
  );
  expect(prompts[0]).toContain("Earlier reply");
  expect(prompts[1]).not.toContain("Earlier reply");
  for (const prompt of prompts) expect(prompt).toContain(workspace.previewUrl);
}, 15000);
