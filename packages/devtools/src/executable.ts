import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

// The runner supplies its own trusted source directory, never the task checkout.
export function toolExecutable(
  name: "agent-browser" | "agent-desktop",
  devtoolsRoot: string,
) {
  const fromPackage = createRequire(join(devtoolsRoot, "package.json"));
  const manifest = fromPackage.resolve(`${name}/package.json`);
  const bin = JSON.parse(readFileSync(manifest, "utf8")).bin?.[name];
  if (typeof bin !== "string" || !bin)
    throw new Error(`Missing ${name} executable. Reinstall dependencies.`);
  return join(dirname(manifest), bin);
}
