import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Miniflare exits synchronously on SIGINT/SIGTERM. In that case asynchronous
// finally blocks don't run. Only remove directories created by this process.
export function createProbeDirectory(
  prefix: "native-passkeys" | "probe-recovery",
) {
  const work = mkdtempSync(join(tmpdir(), "orumai-" + prefix + "-"));
  const remove = () => rmSync(work, { recursive: true, force: true });
  process.once("exit", remove);
  return {
    work,
    close() {
      remove();
      process.off("exit", remove);
    },
  };
}
