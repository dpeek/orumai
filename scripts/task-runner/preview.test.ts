import { once } from "node:events";
import { createServer } from "node:net";
import { previewFor, runTarget } from "./run-preview.ts";
import { expect, it } from "@effect/vitest";
import { itWithUnixSocket } from "../../packages/devtools/test/unix-socket.ts";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localProjects, previewSessions } from "./preview.ts";
import { listenForPreviews } from "./preview-proxy.ts";

const idleMs = 160;
const service = `
import { appendFile } from "node:fs/promises";
await appendFile("started", "x");
await Bun.sleep(80);
const server = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  async fetch(req, server) {
    if (server.upgrade(req, {headers: {"sec-websocket-protocol":"vite-hmr"}})) return;
    const url = new URL(req.url);
    if (url.pathname === "/redirect") return Response.redirect(url.origin + "/go?q=1");
    if (url.pathname === "/slow") await Bun.sleep(400);
    if (url.pathname === "/exit") process.exit(1);
    return Response.json({
      origin: req.headers.get("origin"), host: req.headers.get("host"),
      path: url.pathname + url.search, body: await req.text(), pid: process.pid,
    });
  },
  websocket: { message(ws, text) { ws.send(text); } },
});
const url = "http://127.0.0.1:" + server.port;
console.log(JSON.stringify({type:"ready",version:1,env:{ORUMAI_SESSION_URL:url}}));
await Bun.stdin.text();
await server.stop(true);
`;

async function fixture(idle = idleMs) {
  const root = await mkdtemp(join(tmpdir(), "oru-proxy-test-"));
  const sessions = previewSessions({ root, idleMs: idle, sandbox: () => [] });
  const projects = [];
  for (const name of ["one", "two"]) {
    const path = join(root, name);
    projects.push(name + "=" + path);
    await mkdir(path);
    await writeFile(
      join(path, "package.json"),
      JSON.stringify({
        scripts: { "orumai:session": "bun ./session.ts" },
      }),
    );
    await writeFile(join(path, "session.ts"), service);
  }
  const routes = await localProjects(projects);
  const proxy = await listenForPreviews(routes, 0, sessions.acquire);
  const host = "one.localhost:" + proxy.port;
  const fetchPath = (path: string, init: RequestInit = {}) =>
    fetch("http://127.0.0.1:" + proxy.port + path, {
      redirect: "manual",
      ...init,
      headers: { host, ...init.headers },
      signal: AbortSignal.timeout(4000),
    });
  const running = () => existsSync(join(root, "one.localhost", "session"));
  return {
    root,
    host,
    fetchPath,
    running,
    port: proxy.port,
    async [Symbol.asyncDispose]() {
      proxy.close();
      await sessions.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

it("starts only explicitly registered hosts and rejects cross-origin requests", async () => {
  await using f = await fixture();
  for (const host of [
    "other.localhost",
    "one.localhost.evil",
    "one.localhost:1",
    "one.oru.run",
  ])
    expect((await f.fetchPath("/", { headers: { host } })).status).toBe(404);
  expect(
    (await f.fetchPath("/", { headers: { origin: "https://example.org" } }))
      .status,
  ).toBe(403);
  expect(f.running()).toBe(false);
  await expect(localProjects(["../one=" + f.root])).rejects.toThrow(
    "name=directory",
  );
  await expect(
    localProjects(["one=" + f.root + "/one", "one=" + f.root + "/two"]),
  ).rejects.toThrow("Duplicate");
});

type Reply = {
  pid: number;
  body: string;
  host: string;
  origin: string;
  path: string;
};
it("shares a cold start, forwards requests, isolates projects and restarts after idle", async () => {
  await using f = await fixture();
  const origin = "http://" + f.host;
  const responses = await Promise.all([
    f.fetchPath("/api/test?a=2", {
      method: "POST",
      body: "hello",
      headers: { origin },
    }),
    f.fetchPath("/"),
    f.fetchPath("/", { headers: { host: "two.localhost:" + f.port } }),
  ]);
  const [one, other, two] = await Promise.all(
    responses.map(async (response) => (await response.json()) as Reply),
  );
  expect(one).toMatchObject({
    body: "hello",
    path: "/api/test?a=2",
    origin: "http://" + one!.host,
  });
  expect(one!.pid).toBe(other!.pid);
  expect(one!.pid).not.toBe(two!.pid);
  expect((await f.fetchPath("/redirect")).headers.get("location")).toBe(
    origin + "/go?q=1",
  );
  const slow = (await (await f.fetchPath("/slow")).json()) as Reply;
  expect(slow.pid).toBe(one!.pid);
  await expect.poll(f.running, { timeout: 2500 }).toBe(false);
  const restarted = (await (await f.fetchPath("/")).json()) as Reply;
  expect(restarted.pid).not.toBe(one!.pid);
  expect(await readFile(join(f.root, "one", "started"), "utf8")).toBe("xx");
});

it("keeps a WebSocket active across idle periods, including subprotocol and frames", async () => {
  await using f = await fixture();
  const Socket = WebSocket as typeof WebSocket & {
    new (url: string, options: Bun.WebSocketOptions): WebSocket;
  };
  const socket = new Socket("ws://127.0.0.1:" + f.port + "/ws", {
    headers: { Host: f.host, Origin: "http://" + f.host },
    protocols: ["vite-hmr"],
  });
  try {
    await new Promise<void>((resolve, reject) => {
      socket.onopen = () => resolve();
      socket.onerror = () => reject(new Error("Failed upgrade"));
    });
    expect(socket.protocol).toBe("vite-hmr");
    await Bun.sleep(idleMs * 2);
    const message = new Promise((resolve) => {
      socket.onmessage = (event) => resolve(event.data);
    });
    socket.send("hello");
    expect(await message).toBe("hello");
  } finally {
    socket.close();
  }
  await expect.poll(f.running, { timeout: 2500 }).toBe(false);
});

it("rejects non-loopback handoffs, cleans up the process and allows a fresh attempt", async () => {
  await using f = await fixture();
  const path = join(f.root, "one", "session.ts");
  await writeFile(
    path,
    service.replace('127.0.0.1:" + server.port', 'example.com:" + server.port'),
  );
  expect((await f.fetchPath("/")).status).toBe(503);
  expect(f.running()).toBe(false);
  await writeFile(path, service);
  expect((await f.fetchPath("/")).status).toBe(200);
});

it("streams a waiting page only on a cold browser navigation and reloads the same path", async () => {
  await using f = await fixture();
  await writeFile(
    join(f.root, "one", "session.ts"),
    "await Bun.sleep(600);\n" + service,
  );
  const visit = () =>
    f.fetchPath("/deep?q=abc", {
      headers: { accept: "text/html", "sec-fetch-mode": "navigate" },
    });
  const cold = await visit();
  expect(cold.headers.get("cache-control")).toBe("no-store");
  const html = await cold.text();
  expect(html).toContain("Starting one.localhost");
  expect(html).toContain('http-equiv="refresh"');
  expect(await (await visit()).json()).toMatchObject({ path: "/deep?q=abc" });
});

it("recovers after a running server exits unexpectedly", async () => {
  await using f = await fixture();
  const first = (await (await f.fetchPath("/")).json()) as Reply;
  const failed = await f.fetchPath("/exit").catch(() => null);
  expect(failed?.ok).toBeFalsy();
  await expect.poll(f.running, { timeout: 2500 }).toBe(false);
  const next = (await (await f.fetchPath("/")).json()) as Reply;
  expect(next.pid).not.toBe(first.pid);
});

function git(cwd: string, ...args: string[]) {
  const result = Bun.spawnSync(
    [
      "git",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "user.name=Preview",
      "-c",
      "user.email=preview@example.com",
      ...args,
    ],
    {
      cwd,
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
      },
    },
  );
  if (result.exitCode) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

async function repository(path: string) {
  git(path, "init", "--template=", "-b", "main");
  await writeFile(
    join(path, "package.json"),
    JSON.stringify({
      scripts: {
        "orumai:session": "bun session.ts",
        "orumai:setup": "bun setup.ts",
      },
    }),
  );
  await writeFile(
    join(path, "setup.ts"),
    'await Bun.write("built",await Bun.file("revision").text());',
  );
  await writeFile(
    join(path, "session.ts"),
    service.replace(
      "pid: process.pid,",
      'pid: process.pid, revision: await Bun.file("built").text(),',
    ),
  );
  await writeFile(join(path, "revision"), "first");
  git(path, "add", ".");
  git(path, "commit", "-m", "first");
  return git(path, "rev-parse", "HEAD");
}

it("pins detached commits, refreshes moving branches and leaves the source untouched", async () => {
  await using f = await fixture(3000);
  const repo = join(f.root, "one");
  const first = await repository(repo);
  const visit = async (name: string) => {
    const result = await f.fetchPath("/", {
      headers: { host: "one--" + name + ".localhost:" + f.port },
    });
    expect(result.status).toBe(200);
    expect(result.headers.get("x-oru-commit")).toBe(
      name === "main" ? git(repo, "rev-parse", "HEAD") : first,
    );
    return (await result.json()) as { pid: number; revision: string };
  };
  const [initial, concurrent, pinned] = await Promise.all([
    visit("main"),
    visit("main"),
    visit(first),
  ]);
  expect(initial).toEqual(concurrent);
  expect(initial.revision).toBe("first");
  expect(initial.pid).not.toBe(pinned.pid);
  await writeFile(join(repo, "revision"), "second");
  git(repo, "commit", "-am", "second");
  await writeFile(join(repo, "revision"), "unstaged");
  const before = git(repo, "status", "--porcelain");
  const moved = await visit("main");
  expect(moved.revision).toBe("second");
  expect(moved.pid).not.toBe(initial.pid);
  expect(await visit(first)).toEqual(pinned);
  expect((await visit(first.slice(0, 7))).revision).toBe("first");
  const checkout = join(f.root, "one--main.localhost", "checkout");
  expect(git(checkout, "rev-parse", "HEAD")).toBe(
    git(repo, "rev-parse", "HEAD"),
  );
  expect(git(checkout, "branch", "--show-current")).toBe("");
  expect(git(repo, "status", "--porcelain")).toBe(before);
  expect(await readFile(join(repo, "revision"), "utf8")).toBe("unstaged");
  expect(existsSync(join(repo, "built"))).toBe(false);
}, 12000);

it("preserves paths for case-sensitive branch URLs, fetches explicit origin and reaps checkouts", async () => {
  await using f = await fixture(600);
  const repo = join(f.root, "one");
  const origin = join(f.root, "two");
  const first = await repository(repo);
  await repository(origin);
  git(repo, "remote", "add", "origin", origin);
  git(repo, "branch", "feat/Sidebar", first);
  await writeFile(join(origin, "revision"), "upstream");
  git(origin, "commit", "-am", "remote");
  git(origin, "branch", "feat/Sidebar");
  const visit = async (key: string, ref = "feat%2FSidebar") => {
    const redirect = await f.fetchPath("/deep?" + key + "=" + ref + "&q=1");
    expect(redirect.status).toBe(302);
    const url = new URL(redirect.headers.get("location")!);
    expect(url.pathname + url.search).toBe("/deep?q=1");
    const res = await f.fetchPath(url.pathname + url.search, {
      headers: { host: url.host },
    });
    expect(res.status).toBe(200);
    return {
      host: url.hostname,
      body: (await res.json()) as { revision: string },
    };
  };
  const [local, remote, pinned] = await Promise.all([
    visit("oru-branch"),
    visit("oru-origin"),
    visit("oru-origin", git(origin, "rev-parse", "HEAD")),
  ]);
  expect(pinned.body.revision).toBe("upstream");
  expect(local.body.revision).toBe("first");
  expect(remote.body.revision).toBe("upstream");
  expect(remote.host).not.toEqual(local.host);
  expect(git(repo, "branch", "-r")).toBe("");
  await expect
    .poll(() => existsSync(join(f.root, remote.host, "checkout")), {
      timeout: 3000,
    })
    .toBe(false);
}, 10000);

it("rejects unknown refs, revision expressions and non-commit objects before running a script", async () => {
  await using f = await fixture();
  const repo = join(f.root, "one");
  await repository(repo);
  const tree = git(repo, "rev-parse", "HEAD^{tree}");
  for (const ref of [tree, "missing", "deadbeef"]) {
    expect(
      (
        await f.fetchPath("/", {
          headers: { host: "one--" + ref + ".localhost:" + f.port },
        })
      ).status,
    ).toBe(404);
  }
  expect((await f.fetchPath("/?oru-branch=main&oru-origin=main")).status).toBe(
    400,
  );
  const redirect = await f.fetchPath("/?oru-branch=main~1");
  const { host } = new URL(redirect.headers.get("location")!);
  expect((await f.fetchPath("/", { headers: { host } })).status).toBe(400);
  expect(f.running()).toBe(false);
  expect(existsSync(join(repo, "built"))).toBe(false);
});

itWithUnixSocket("serves the agent's live edits then the published revision at one URL after checkout removal", async () => {
  await using f = await fixture();
  const source = join(f.root, "one");
  await repository(source);
  const home = await mkdtemp("/tmp/oru-run-");
  const sessions = previewSessions({
    root: home,
    previewHome: home,
    fixtureRepo: source,
    idleMs: 3000,
    sandbox: () => [],
  });
  const proxy = await listenForPreviews(
    new Map([["one.preview.example", source]]),
    0,
    sessions.acquire,
    { domain: "preview.example", authorized: async () => true },
  );
  const controller = new AbortController();
  const live = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    websocket: {
      message(ws, message) {
        ws.send(message);
      },
    },
    async fetch(req, server) {
      if (server.upgrade(req)) return;
      if (
        new URL(req.url).pathname === "/api/auth/signIn" &&
        req.method === "POST"
      )
        return new Response(null, {
          headers: {
            "Set-Cookie":
              "__Host-effect-auth-session=live; Secure; HttpOnly; Path=/",
          },
        });
      if (new URL(req.url).pathname === "/app")
        return new Response("live", {
          headers: { "Content-Type": "text/html" },
        });
      return Response.json({
        revision: await Bun.file(join(source, "revision")).text(),
        path: new URL(req.url).pathname,
      });
    },
  });
  try {
    await writeFile(
      join(home, "access.json"),
      JSON.stringify({
        domain: "preview.example",
        repositories: { "test/one": "one" },
      }),
    );
    const preview = (await previewFor("test/one", crypto.randomUUID(), home))!;
    const host = new URL(preview.url).host;
    const visit = async () => {
      const r = await fetch("http://127.0.0.1:" + proxy.port + "/deep", {
        headers: { host, "x-forwarded-proto": "https" },
        signal: AbortSignal.timeout(5000),
      });
      expect(r.status).toBe(200);
      return r.json();
    };
    const session = await preview.live(
      source,
      live.url.origin,
      controller.signal,
      [],
      true,
    );
    // The gateway must use the private socket, even if the recorded TCP
    // port has been reused or is no longer listening.
    const record = join(home, "runs", host.split(".")[0] + ".json");
    await writeFile(
      record,
      JSON.stringify({
        ...(await Bun.file(record).json()),
        live: "http://127.0.0.1:1",
      }),
    );
    const page = await fetch("http://127.0.0.1:" + proxy.port + "/app", {
      headers: {
        host,
        "x-forwarded-proto": "https",
        accept: "text/html",
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
      },
      signal: AbortSignal.timeout(5000),
    });
    expect(await page.text()).toBe("live");
    expect(page.headers.get("set-cookie")).toContain(
      "__Host-effect-auth-session=live",
    );
    await writeFile(join(source, "revision"), "edit");
    expect(await visit()).toMatchObject({ revision: "edit", path: "/deep" });
    const Socket = WebSocket as typeof WebSocket & {
      new (url: string, options: Bun.WebSocketOptions): WebSocket;
    };
    const socket = new Socket("ws://127.0.0.1:" + proxy.port + "/hmr", {
      headers: {
        Host: host,
        Origin: "https://" + host,
        "x-forwarded-proto": "https",
      },
    });
    const closed = new Promise<void>((resolve) => {
      socket.onclose = () => resolve();
    });
    const frame = await new Promise((resolve, reject) => {
      socket.onopen = () => socket.send("hmr");
      socket.onmessage = (event) => resolve(event.data);
      socket.onerror = () => reject(new Error("Live upgrade failed"));
    });
    expect(frame).toBe("hmr");
    git(source, "commit", "-am", "publish");
    const final = git(source, "rev-parse", "HEAD");
    await session.checkpoint(final);
    await writeFile(join(source, "revision"), "later change");
    expect(await visit()).toMatchObject({ revision: "later change" });
    await session.finish(final);
    await closed;
    await rm(source, { recursive: true });
    expect(await visit()).toMatchObject({ revision: "edit", path: "/deep" });
  } finally {
    controller.abort();
    proxy.close();
    await sessions.close();
    await live.stop(true);
    await rm(home, { recursive: true, force: true });
  }
}, 15000);

itWithUnixSocket("falls back to the last checkpoint on disconnect and saves tracked edits on shutdown", async () => {
  await using f = await fixture();
  const repo = join(f.root, "one");
  await repository(repo);
  const home = await mkdtemp("/tmp/oru-run-");
  const controller = new AbortController();
  try {
    const id = crypto.randomUUID();
    expect(await previewFor("test/one", id, home)).toBeUndefined();
    await writeFile(
      join(home, "access.json"),
      JSON.stringify({
        domain: "preview.example",
        repositories: { "test/one": "one" },
      }),
    );
    expect(await previewFor("test/two", id, home)).toBeUndefined();
    const preview = (await previewFor("test/one", id, home))!;
    const label = "one--r" + id.replaceAll("-", "");
    expect(preview.url).toBe("https://" + label + ".preview.example/");
    await expect(runTarget(label, 1, home)).rejects.toMatchObject({
      status: 404,
    });
    const session = await preview.live(
      repo,
      "http://localhost:9876",
      controller.signal,
    );
    await writeFile(join(repo, "revision"), "candidate");
    git(repo, "commit", "-am", "checkpoint");
    const head = git(repo, "rev-parse", "HEAD");
    await session.checkpoint(head);
    await writeFile(join(repo, "revision"), "unfinished");
    await writeFile(join(repo, "untracked"), "private");
    controller.abort();
    await expect
      .poll(async () => (await runTarget(label, 1, home)).sha)
      .toBe(head);
    await session.finish();
    const { archive, sha } = await runTarget(label, 1, home);
    expect(git(archive!, "show", sha + ":revision")).toBe("unfinished");
    expect(git(archive!, "ls-tree", sha!, "untracked")).toBe("");
    expect(git(repo, "rev-parse", "HEAD")).toBe(head);
    expect(git(repo, "stash", "list")).toBe("");
    expect(await readFile(join(repo, "revision"), "utf8")).toBe("unfinished");
    const chat = (await previewFor("test/one", "chat", home))!;
    expect(chat.url).toBe("https://one--chat.preview.example/");
    await chat.pin(repo, git(repo, "rev-parse", "HEAD^"));
    await chat.pin(repo, head);
    expect((await runTarget("one--chat", 1, home)).sha).toBe(head);
    expect((await runTarget(label, 1, home)).sha).toBe(sha);
  } finally {
    controller.abort();
    await rm(home, { recursive: true, force: true });
  }
}, 15000);

itWithUnixSocket("drains large live assets even when the upstream closes after the last byte", async () => {
  await using f = await fixture();
  const source = join(f.root, "one");
  await repository(source);
  const home = await mkdtemp("/tmp/oru-drain-");
  const controller = new AbortController();
  const asset = Buffer.alloc(512 * 1024 + 17, "test-image");
  const upstream = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.once("data", (request) => {
      const connection = /connection: keep-alive/i.test(request.toString())
        ? "keep-alive"
        : "close";
      socket.write(
        "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: " +
          asset.length +
          "\r\nX-Upstream-Connection: " +
          connection +
          "\r\nConnection: close\r\n\r\n",
      );
      socket.end(asset);
    });
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const sessions = previewSessions({
    root: home,
    previewHome: home,
    idleMs: 3000,
    sandbox: () => [],
  });
  const proxy = await listenForPreviews(
    new Map([["one.preview.example", source]]),
    0,
    sessions.acquire,
    { domain: "preview.example", authorized: async () => true },
  );
  try {
    const address = upstream.address();
    if (!address || typeof address === "string")
      throw new Error("Missing test port");
    await writeFile(
      join(home, "access.json"),
      JSON.stringify({
        domain: "preview.example",
        repositories: { "test/one": "one" },
      }),
    );
    const preview = (await previewFor("test/one", crypto.randomUUID(), home))!;
    await preview.live(
      source,
      "http://127.0.0.1:" + address.port,
      controller.signal,
    );
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        const response = await fetch(
          "http://127.0.0.1:" + proxy.port + "/image.png",
          {
            headers: {
              host: new URL(preview.url).host,
              "x-forwarded-proto": "https",
            },
            signal: AbortSignal.timeout(5000),
          },
        );
        expect(response.headers.get("x-upstream-connection")).toBe(
          "keep-alive",
        );
        const bytes = await response.bytes();
        expect(bytes.length).toBe(asset.length);
        expect(asset.equals(bytes)).toBe(true);
      }),
    );
  } finally {
    controller.abort();
    upstream.close();
    proxy.close();
    await sessions.close();
    await rm(home, { recursive: true, force: true });
  }
}, 15000);

it("only offers a seeded login for the configured project and matching browser origin", async () => {
  await using f = await fixture();
  const one = join(f.root, "one");
  const two = join(f.root, "two");
  const sessions = previewSessions({
    root: f.root,
    idleMs: 3000,
    sandbox: () => [],
    fixtureRepo: one,
  });
  const offered = async (repo: string, host: string, browser: string) => {
    await writeFile(
      join(repo, "session.ts"),
      service.replace(
        "version:1,env:",
        "version:1,browser:{engine:'headless-shell'," + browser + "},env:",
      ),
    );
    const lease = await sessions.acquire(host, repo, 0);
    try {
      return !!(await lease.ready).login;
    } finally {
      lease.release();
    }
  };
  try {
    const enabled = 'url:url+"/app/tasks",fixtureLogin:true';
    expect(await offered(two, "other.example", enabled)).toBe(false);
    expect(
      await offered(one, "disabled.example", "url,fixtureLogin:false"),
    ).toBe(false);
    expect(
      await offered(
        one,
        "different.example",
        "url:'http://localhost:1',fixtureLogin:true",
      ),
    ).toBe(false);
    expect(await offered(one, "enabled.example", enabled)).toBe(true);
  } finally {
    await sessions.close();
  }
}, 10000);
