import { expect, it } from "@effect/vitest";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { itWithUnixSocket } from "../../packages/devtools/test/unix-socket.ts";
import {
  serveRunner,
  servicePaths,
  type RunnerControl,
  type Release,
} from "./control.ts";
import { lockRunner, liveOwner } from "./runner-lock.ts";
import { manageRunner, launchAgent } from "./service-manager.ts";
import {
  drain,
  followRunnerLog,
  requestRelease,
  runnerStatus,
} from "./service-client.ts";

it("respects live legacy locks", async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "oru-lock-"));
  const path = join(tmp.path, ".lock");
  writeFileSync(path, String(process.pid));
  await expect(lockRunner(tmp.path)).rejects.toThrow("already holds");
  expect(await liveOwner(tmp.path)).toBe(process.pid);
});

it("recovers a killed fixture's lock without displacing another holder", async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "oru-lock-"));
  const child = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      "-e",
      `
    import { lockRunner } from "./scripts/task-runner/runner-lock.ts";
    await using lock=await lockRunner(${JSON.stringify(tmp.path)});
    console.log("locked");
    await Bun.stdin.text();
  `,
    ],
    { stdin: "pipe", stdout: "pipe", stderr: "inherit" },
  );
  try {
    const reader = child.stdout.getReader();
    const result = await reader.read();
    expect(new TextDecoder().decode(result.value)).toContain("locked");
    expect(await liveOwner(tmp.path)).toBe(child.pid);
    await expect(lockRunner(tmp.path)).rejects.toThrow("active");
  } finally {
    child.kill("SIGKILL");
    await child.exited;
  }
  {
    await using lock = await lockRunner(tmp.path);
    expect(await liveOwner(tmp.path)).toBe(process.pid);
    await expect(lockRunner(tmp.path)).rejects.toThrow("active");
  }
  expect(existsSync(join(tmp.path, ".lock"))).toBe(false);
});

it("keeps launchd configuration independent of the login token", () => {
  const xml = launchAgent(
    "/tmp/mock",
    "/a & b",
    "/private/runner",
    "/private/start.sock",
  );
  expect(xml).toContain("/a &amp; b");
  expect(xml).not.toContain("TOKEN");
  expect(xml).not.toContain("API_KEY");
});

it("follows a quiet runner without an HTTP stream and detaches without stopping it", async () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "oru-log-"));
  await using lock = await lockRunner(tmp.path);
  const { root, log } = servicePaths(tmp.path);
  mkdirSync(root);
  writeFileSync(log, "first event\n");
  const detach = new AbortController();
  const reader = followRunnerLog(tmp.path, process.pid, detach.signal);
  expect((await reader.next()).value).toBe("first event\n");
  const next = reader.next();
  await Bun.sleep(500);
  appendFileSync(log, "after idle\n");
  expect((await next).value).toBe("after idle\n");
  const waiting = reader.next();
  detach.abort();
  expect((await waiting).done).toBe(true);
  expect(await liveOwner(tmp.path)).toBe(process.pid);
});

itWithUnixSocket(
  "attaches to an existing service and drains in-flight work before releasing its lock",
  async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "oru-"));
    const directory = tmp.path;
    const { log } = servicePaths(directory);
    const ready = Promise.withResolvers<RunnerControl>();
    const release = Promise.withResolvers<Release>();
    const task = Promise.withResolvers<void>();
    const deploying = Promise.withResolvers<void>();
    const info = {
      source: directory,
      version: "fixture",
      origin: "http://localhost:43210",
    };
    const service = serveRunner(directory, info, async (control) => {
      control.tasks.set("id", {
        project: "example",
        taskId: "id",
        title: "test",
      });
      control.deploy = () => {
        deploying.resolve();
        return release.promise;
      };
      control.ready = true;
      ready.resolve(control);
      await task.promise;
    });
    const control = await Promise.race([
      ready.promise,
      service.then(() => {
        throw Error("unexpected stop");
      }),
    ]);
    try {
      const status = await manageRunner(directory, "start", async () => {
        throw Error("unexpected login");
      });
      expect(status).toMatchObject({
        phase: "running",
        version: "fixture",
        tasks: [{ taskId: "id" }],
      });
      writeFileSync(log, "test event\n");
      const attached = followRunnerLog(
        directory,
        status!.pid,
        AbortSignal.timeout(4000),
      );
      expect((await attached.next()).value).toBe("test event\n");
      const end = attached.next();
      const deployingNow = requestRelease(directory);
      await deploying.promise;
      await expect(requestRelease(directory)).rejects.toThrow(
        "already running",
      );
      const stopping = drain(directory, status!);
      await new Promise<void>((resolve) =>
        control.intake.signal.addEventListener("abort", () => resolve(), {
          once: true,
        }),
      );
      expect(await runnerStatus(directory)).toMatchObject({
        phase: "draining",
        manual: true,
      });
      await expect(requestRelease(directory)).rejects.toThrow("not accepting");
      expect(await liveOwner(directory)).toBe(process.pid);
      release.resolve({ sha: "fixture" });
      expect(await deployingNow).toEqual({ sha: "fixture" });
      task.resolve();
      await Promise.all([stopping, service]);
      expect((await end).done).toBe(true);
      expect(await runnerStatus(directory)).toBeUndefined();
      expect(await liveOwner(directory)).toBeUndefined();
    } finally {
      task.resolve();
      release.resolve({ sha: "fixture" });
      await service;
    }
  },
);
