import { setTimeout } from "node:timers/promises";

export function bunExecutable() {
  const executable = Bun.which("bun");
  if (!executable) throw new Error("Install Bun on the runner host.");
  return executable;
}

function hasNoLiveDarwinGroupMembers(pgid: number) {
  const processes = Bun.spawnSync(["/bin/ps", "-ax", "-o", "pgid=,stat="], {
    stderr: "ignore",
  });
  return (
    processes.exitCode === 0 &&
    !processes.stdout
      .toString()
      .split("\n")
      .some((line) => {
        const [group, state] = line.trim().split(/\s+/u);
        return Number(group) === pgid && !state?.startsWith("Z");
      })
  );
}

export async function stopProcessGroup(child: ReturnType<typeof Bun.spawn>) {
  if (process.platform === "win32") {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const stop = Bun.spawn(
      ["taskkill", "/PID", String(child.pid), "/T", "/F"],
      {
        stdout: "ignore",
        stderr: "inherit",
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (
      (await stop.exited) !== 0 &&
      child.exitCode === null &&
      child.signalCode === null
    )
      throw new Error(`Could not stop the process tree (${child.pid}).`);
    await child.exited;
    return;
  }

  await stopUnixProcessGroup(child.pid);
}

export async function stopUnixProcessGroup(pid: number) {
  const signalGroup = (signal: NodeJS.Signals | 0) => {
    try {
      process.kill(-pid, signal);
      return true;
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === "ESRCH") return false;
      // macOS can return EPERM when only unreaped exits remain in the group.
      if (
        code === "EPERM" &&
        process.platform === "darwin" &&
        hasNoLiveDarwinGroupMembers(pid)
      )
        return false;
      throw error;
    }
  };
  // The launcher can exit before its children.
  for (const signal of ["SIGINT", "SIGTERM", "SIGKILL"] as const) {
    if (!signalGroup(signal)) return;
    for (let attempt = 0; attempt < 20; attempt++) {
      if (!signalGroup(0)) return;
      await setTimeout(150);
    }
  }
  throw new Error(`Process group ${pid} did not exit.`);
}

export async function waitForProcessGroup(
  child: ReturnType<typeof Bun.spawn>,
  signal: AbortSignal,
) {
  let stopping: Promise<void> | undefined;
  const stop = () => (stopping ??= stopProcessGroup(child));
  const abort = () => {
    void stop().catch(() => undefined);
  };
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  try {
    return await child.exited;
  } finally {
    signal.removeEventListener("abort", abort);
    await stop();
  }
}
