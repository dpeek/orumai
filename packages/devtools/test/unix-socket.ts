import { it } from "@effect/vitest";
import { once } from "node:events";
import { mkdtempDisposableSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

async function canBindUnixSocket() {
  using temp = mkdtempDisposableSync(join(tmpdir(), "oru-live-"));
  const server = createServer();
  try {
    server.listen(join(temp.path, "probe.sock"));
    await once(server, "listening");
  } catch (error) {
    // The task-runner sandbox denies Unix socket binds on macOS.
    if ((error as NodeJS.ErrnoException).code === "EPERM") return false;
    throw error;
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return true;
}

export const itWithUnixSocket = it.skipIf(!(await canBindUnixSocket()));
