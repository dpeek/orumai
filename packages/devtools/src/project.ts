import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { name as dependency } from "../package.json";

export function readManifest(path: string) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error(
      `Could not read ${path}. Check that it contains valid JSON.`,
    );
  }
}

export function findProject() {
  let root = process.cwd();
  while (true) {
    const manifest = join(root, "package.json");
    if (existsSync(manifest)) {
      const pkg = readManifest(manifest);
      if (typeof pkg?.devDependencies?.[dependency] === "string") {
        // The project owns both the version and the location of the binary.
        const installed = join(root, "node_modules", dependency);
        const file = join(installed, "package.json");
        const bin = existsSync(file) && readManifest(file)?.bin?.oru;
        if (
          typeof bin !== "string" ||
          !bin ||
          !existsSync(join(installed, bin))
        )
          throw new Error(
            `Run bun install in ${root} to install ${dependency}.`,
          );
        return { root, entry: realpathSync(join(installed, bin)) };
      }
    }
    const parent = dirname(root);
    if (parent === root || existsSync(join(root, ".git"))) break;
    root = parent;
  }
}
