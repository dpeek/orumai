import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { assertStopped, directory, moveBundle, type Build } from "./bundles.ts";

export function checkUpdate(
  installed: Build,
  next: Build,
  isAncestor: (sha: string) => boolean,
) {
  if (installed.digest === next.digest) return;
  const previous = installed.revision.replace(/^local-/, "");
  // A locally built checkout can contain uncommitted Apple changes.
  if (previous === next.revision || !isAncestor(previous)) {
    throw new Error(
      "The published app would overwrite local or newer changes. Use apple:install to explicitly install your checkout.",
    );
  }
}

export function temporary<T>(parent: string, fn: (path: string) => T) {
  const path = mkdtempSync(join(parent, ".orumai-build-"));
  try {
    return fn(path);
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
}

export function installPaths(parent: string) {
  mkdirSync(parent, { recursive: true });
  const dir = realpathSync(parent);
  const backup = join(dir, ".orumai-rollback");
  if (!directory(backup)) mkdirSync(backup, { mode: 0o700 });
  return {
    target: join(dir, "Orumai.app"),
    previous: join(backup, "Orumai.app"),
  };
}

type Paths = ReturnType<typeof installPaths>;
type Operations = {
  inspect: (path: string, allowExpired: boolean) => void;
  move: typeof moveBundle;
  stopped: typeof assertStopped;
};

export function operations(inspect: Operations["inspect"]): Operations {
  return { inspect, move: moveBundle, stopped: assertStopped };
}

// All copies are already staged on the destination volume. The final swap
// simultaneously activates the candidate and preserves the last working app.
export function activate(
  { target, previous }: Paths,
  staged: string,
  ops: Operations,
) {
  ops.inspect(staged, false);
  if (!directory(target)) {
    ops.move(staged, target, false);
    return;
  }
  ops.inspect(target, true);
  const hasPrevious = directory(previous);
  if (hasPrevious) ops.inspect(previous, true);
  ops.stopped(target);
  ops.stopped(previous);
  ops.move(staged, previous, hasPrevious);
  try {
    ops.move(previous, target, true);
  } catch (error) {
    ops.move(previous, staged, hasPrevious);
    throw error;
  }
}

export function rollback({ target, previous }: Paths, ops: Operations) {
  if (!directory(target) || !directory(previous))
    throw new Error("No previous daily app is available to restore.");
  ops.inspect(target, true);
  ops.inspect(previous, false);
  ops.stopped(target);
  ops.stopped(previous);
  ops.move(previous, target, true);
}
