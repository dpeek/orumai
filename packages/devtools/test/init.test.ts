import { expect, it } from "@effect/vitest";
import {
  existsSync,
  mkdtempDisposableSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { version } from "../package.json";
import { init } from "../src/init.ts";

it("adds only missing settings to an existing project and is safe to rerun", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "oru-existing-"));
  const path = join(root.path, "package.json");
  const tsconfig = join(root.path, "tsconfig.json");
  const pkg = {
    name: "existing",
    workspaces: ["tools/*"],
    scripts: { build: "tsc", "orumai:setup": "bun run setup" },
    devDependencies: { typescript: "6.0.0" },
  };
  writeFileSync(path, JSON.stringify(pkg));
  const original = '{"extends":"./strict.json"}\n';
  writeFileSync(tsconfig, original);
  await init([root.path, "--no-install"]);
  const updated = readFileSync(path, "utf8");
  expect(JSON.parse(updated)).toEqual({
    ...pkg,
    scripts: { ...pkg.scripts, "orumai:verify": "oru verify" },
    devDependencies: { ...pkg.devDependencies, "@orumai/devtools": version },
  });
  await init([root.path, "--no-install"]);
  expect(readFileSync(path, "utf8")).toBe(updated);
  expect(readFileSync(tsconfig, "utf8")).toBe(original);
  expect(existsSync(join(root.path, "apps"))).toBe(false);
  expect(existsSync(join(root.path, "packages"))).toBe(false);
});

it("leaves a configured project and its own DevTools pin untouched", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "oru-configured-"));
  const path = join(root.path, "package.json");
  const contents = JSON.stringify({
    scripts: { "orumai:setup": "setup", "orumai:verify": "verify" },
    devDependencies: { "@orumai/devtools": "workspace:*" },
  });
  writeFileSync(path, contents);
  await init([root.path, "--no-install"]);
  expect(readFileSync(path, "utf8")).toBe(contents);
  expect(
    JSON.parse(readFileSync(join(root.path, "tsconfig.json"), "utf8")),
  ).toEqual({ extends: "@orumai/devtools/base.json" });
});

it("refuses to mix a starter with existing source or rewrite invalid settings", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "oru-fail-"));
  const path = join(root.path, "package.json");
  writeFileSync(join(root.path, "index.ts"), "export {};");
  const run = () => init([root.path, "--no-install"]);
  await expect(run()).rejects.toThrow("empty directory");
  expect(existsSync(path)).toBe(false);
  for (const invalid of [
    "{",
    "null",
    '{"scripts":[]}',
    '{"devDependencies":1}',
  ]) {
    writeFileSync(path, invalid);
    await expect(run()).rejects.toThrow();
    expect(readFileSync(path, "utf8")).toBe(invalid);
    expect(existsSync(join(root.path, "tsconfig.json"))).toBe(false);
  }
});

it("links the current source only when requested and preserves the local pin", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "oru-source-"));
  await init([root.path, "--local", "--no-install"]);
  await init([root.path, "--no-install"]);
  const pkg = JSON.parse(readFileSync(join(root.path, "package.json"), "utf8"));
  expect(pkg.devDependencies["@orumai/devtools"]).toMatch(/^link:.*devtools$/);
});
