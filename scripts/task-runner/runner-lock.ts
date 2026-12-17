import { Database } from "bun:sqlite";
import { link, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

export class LockBusy extends Error {}

// The OS releases SQLite's writer lock when the last connection closes,
// including on SIGKILL. Never unlink the database while another opener waits.
export async function exclusive(directory: string, name: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const db = new Database(join(directory, name + ".sqlite"));
  try {
    db.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE");
  } catch (error) {
    db.close();
    if ((error as { code?: string }).code === "SQLITE_BUSY")
      throw new LockBusy(`Another ${name} is active. Use oru runner status.`);
    throw error;
  }
  return { [Symbol.dispose]: () => db.close() };
}

export async function liveOwner(directory: string) {
  let text: string;
  try {
    text = await readFile(join(directory, ".lock"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const pid = Number(text);
  if (!Number.isSafeInteger(pid) || pid <= 0)
    throw new Error("Cannot identify the existing runner lock owner.");
  try {
    process.kill(pid, 0);
    return pid;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    return null; // Stale marker, distinct from a missing file.
  }
}

export async function lockRunner(directory: string) {
  const lease = await exclusive(directory, "runner");
  const path = join(directory, ".lock");
  try {
    // Older runners hold only the PID file. Respect a live legacy owner.
    const owner = await liveOwner(directory);
    if (owner) throw new Error(`Runner PID ${owner} already holds ${path}.`);
    if (owner === null) await rm(path);
    // Publish a complete PID atomically. link fails if a legacy runner won.
    const temporary = path + ".new";
    await rm(temporary, { force: true });
    await writeFile(temporary, String(process.pid), {
      mode: 0o600,
      flag: "wx",
    });
    await link(temporary, path);
    await rm(temporary);
  } catch (error) {
    lease[Symbol.dispose]();
    throw error;
  }
  return {
    async [Symbol.asyncDispose]() {
      try {
        await rm(path, { force: true });
      } finally {
        lease[Symbol.dispose]();
      }
    },
  };
}
