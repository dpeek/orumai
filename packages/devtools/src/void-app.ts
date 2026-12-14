import { existsSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { voidAppPaths } from "./commands.ts";
import type { ProjectConfig } from "./config.ts";
import { readManifest } from "./project.ts";

export function findVoidApp(config: ProjectConfig, root = process.cwd()) {
  const base = realpathSync(root);
  function external(path: string) {
    const local = relative(base, realpathSync(path));
    return local === ".." || local.startsWith(".." + sep) || isAbsolute(local);
  }
  for (const app of voidAppPaths(config)) {
    const dir = join(root, app);
    const file = join(dir, "package.json");
    if (!existsSync(file)) continue;
    // A symlink must not route a deployment outside the selected project.
    if (external(dir) || external(file)) {
      if (config?.void)
        throw new Error("Void app must stay inside the project root.");
      continue;
    }
    const pkg = readManifest(file);
    if (
      [pkg?.dependencies?.void, pkg?.devDependencies?.void].some(
        (value) => typeof value === "string" && value.trim(),
      )
    )
      return app;
  }
  if (config?.void)
    throw new Error(
      `Expected a void dependency in ${config.void.app}/package.json.`,
    );
}
