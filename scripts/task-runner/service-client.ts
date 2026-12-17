import { existsSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { servicePaths, type RunnerStatus, type Release } from "./control.ts";
import { liveOwner } from "./runner-lock.ts";

async function request(directory: string, route: string, signal?: AbortSignal) {
  const response = await fetch("http://localhost/" + route, {
    unix: servicePaths(directory).socket,
    redirect: "error",
    method: route === "deploy-main" || route === "stop" ? "POST" : "GET",
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new Error(await response.text());
  return response;
}

export async function runnerStatus(
  directory: string,
): Promise<RunnerStatus | undefined> {
  if (!existsSync(servicePaths(directory).socket)) return;
  try {
    return (await (
      await request(directory, "status", AbortSignal.timeout(5000))
    ).json()) as RunnerStatus;
  } catch (error) {
    if (
      !["ECONNREFUSED", "ENOENT", "ECONNRESET", "ConnectionRefused"].includes(
        (error as NodeJS.ErrnoException).code ?? "",
      )
    )
      throw error;
  }
}

export function describeRunner(state: RunnerStatus) {
  const age = Math.max(0, Math.floor((Date.now() - state.started) / 1000));
  return [
    `Runner ${state.phase} · PID ${state.pid} · ${state.version} · uptime ${Math.floor(age / 3600)}h ${Math.floor(age / 60) % 60}m ${age % 60}s`,
    `${state.origin} · ${state.source}`,
    `${state.tasks.length} active tasks · ${state.chats.length} chats · ${state.deploymentStatusUnavailable ? "deployment status unavailable" : state.deployments.length + Number(state.manual) + " deployments"}`,
    ...state.tasks.map((t) => `  ${t.project} · ${t.title} · ${t.taskId}`),
    ...state.chats.map((id) => `  Chat · ${id}`),
    ...state.deployments.map(
      (d) => `  ${d.repository} · ${d.sha.slice(0, 12)} · ${d.taskId}`,
    ),
    ...(state.manual ? ["  Manual production deployment of origin/main"] : []),
  ]
    .join("\n")
    .replace(/[\p{Cc}]/gu, (c) => (c === "\n" ? c : ""));
}

export async function showStatus(directory: string) {
  const state = await runnerStatus(directory);
  if (state) return console.log(describeRunner(state));
  const pid = await liveOwner(directory);
  console.log(
    pid
      ? `Runner lock held by PID ${pid} without a control socket (legacy or one-shot runner).`
      : "Runner stopped.",
  );
}

async function recentLog(path: string, offset?: number) {
  const file = Bun.file(path);
  if (!(await file.exists())) return { offset: 0, text: "" };
  const size = file.size;
  if (!size) return { offset: 0, text: "" };
  const start =
    offset === undefined || offset > size ? Math.max(0, size - 65536) : offset;
  const text = await file.slice(start, size).text();
  return {
    offset: size,
    text:
      offset === undefined
        ? text.trimEnd().split("\n").slice(-60).join("\n") + "\n"
        : text,
  };
}

export async function showLogs(directory: string) {
  const { text } = await recentLog(servicePaths(directory).log);
  process.stdout.write(text || "No runner log yet.\n");
}

// Both processes have access to the private log. Following it here also
// works with running services whose idle HTTP streams time out.
export async function* followRunnerLog(
  directory: string,
  pid: number,
  signal: AbortSignal,
) {
  const { log } = servicePaths(directory);
  let offset: number | undefined;
  while (!signal.aborted) {
    const running = (await liveOwner(directory)) === pid;
    const next = await recentLog(log, offset);
    if (offset === undefined || next.text) yield next.text;
    offset = next.offset;
    if (!running || signal.aborted) return;
    await setTimeout(400, undefined, { signal }).catch((error) => {
      if (!signal.aborted) throw error;
    });
  }
}

export async function attach(
  directory: string,
  pid: number,
  signal: AbortSignal,
) {
  const stream = followRunnerLog(directory, pid, signal);
  const history = await stream.next();
  if (history.done) return;
  if (history.value)
    process.stdout.write("Recent runner log\n" + history.value);
  console.log(
    "Attached to the runner. Ctrl+C detaches. Use oru runner stop to drain.",
  );
  for await (const text of stream) process.stdout.write(text);
}

export async function requestRelease(directory: string): Promise<Release> {
  return (await (await request(directory, "deploy-main")).json()) as Release;
}

export async function drain(directory: string, state: RunnerStatus) {
  console.log(`Waiting for runner ${state.pid} to finish its work…`);
  await (await request(directory, "stop", AbortSignal.timeout(5000))).text();
  while ((await liveOwner(directory)) === state.pid) await setTimeout(250);
  console.log("Runner stopped.");
}
