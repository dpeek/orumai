import { chmod, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { lockRunner } from "./runner-lock.ts";

export type Release = { sha: string; versionId?: string | undefined };
export type Activity = { project: string; taskId: string; title: string };
export type Pending = { repository: string; taskId: string; sha: string };

export class RunnerControl {
  readonly intake = new AbortController();
  readonly tasks = new Map<string, Activity>();
  readonly chats = new Set<string>();
  pending: () => Promise<Pending[]> = async () => [];
  deploy?: () => Promise<Release>;
  manual?: Promise<Release> | undefined;
  ready = false;

  stop() {
    if (!this.intake.signal.aborted) {
      console.log(
        "Draining the runner. Waiting for active tasks and deployments.",
      );
      this.intake.abort();
    }
  }

  async deployMain() {
    if (this.intake.signal.aborted || !this.ready)
      throw new Error("The runner is not accepting deployments.");
    if (!this.deploy)
      throw new Error(
        "The Orumai production project is unavailable on this runner.",
      );
    if (this.manual) throw new Error("A manual deployment is already running.");
    this.manual = this.deploy();
    try {
      return await this.manual;
    } finally {
      this.manual = undefined;
    }
  }
}

export function servicePaths(directory: string) {
  const root = join(directory, "service");
  return {
    root,
    socket: join(root, "control.sock"),
    log: join(root, "runner.log"),
  };
}

export type ServiceInfo = { source: string; version: string; origin: string };
export type RunnerStatus = ServiceInfo & {
  pid: number;
  started: number;
  phase: "starting" | "running" | "draining";
  tasks: Activity[];
  chats: string[];
  deployments: Pending[];
  deploymentStatusUnavailable?: boolean;
  manual: boolean;
};

export async function serveRunner(
  directory: string,
  info: ServiceInfo,
  work: (control: RunnerControl) => Promise<void>,
) {
  const { root, socket } = servicePaths(directory);
  await using lock = await lockRunner(directory);
  await mkdir(root, { mode: 0o700, recursive: true });
  await chmod(root, 0o700);
  await rm(socket, { force: true });
  const control = new RunnerControl();
  const started = Date.now();
  const status = async (): Promise<RunnerStatus> => {
    // A damaged journal must not prevent an operator from stopping the runner.
    const deployments = await control.pending().catch(() => undefined);
    return {
      ...info,
      pid: process.pid,
      started,
      phase: control.intake.signal.aborted
        ? "draining"
        : control.ready
          ? "running"
          : "starting",
      tasks: [...control.tasks.values()],
      chats: [...control.chats],
      manual: !!control.manual,
      deployments: deployments ?? [],
      deploymentStatusUnavailable: deployments === undefined,
    };
  };
  // Releases can run silently for minutes. Bun 1.4 honors idleTimeout on
  // Unix listeners but only types it for TCP. A per-request override alone
  // still resets the connection after ten seconds.
  const listener = { unix: socket, idleTimeout: 0 };
  const server = Bun.serve({
    ...(listener as { unix: string }),
    maxRequestBodySize: 1024,
    async fetch(request) {
      const route = request.method + " " + new URL(request.url).pathname;
      try {
        if (route === "GET /status") return Response.json(await status());
        if (route === "POST /stop") {
          control.stop();
          return new Response("Draining");
        }
        if (route === "POST /deploy-main")
          return Response.json(await control.deployMain());
        return new Response("Unknown runner command", { status: 404 });
      } catch (error) {
        return new Response(
          error instanceof Error ? error.message : "Runner operation failed.",
          { status: 409 },
        );
      }
    },
  });
  try {
    await chmod(socket, 0o600);
    console.log(
      `Runner ${info.version} started (PID ${process.pid}) at ${new Date(started).toISOString()}.`,
    );
    await work(control);
  } finally {
    control.stop();
    await control.manual?.catch(() => {});
    console.log("Runner stopped.");
    await server.stop();
    await rm(socket, { force: true });
  }
}
