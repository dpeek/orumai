import { defineConfig } from "@orumai/devtools";

export default defineConfig({
  // Start strict formatting and linting in the CLI and its shared packages.
  files: ["apps/cli", "packages/core", "packages/devtools", "oru.config.ts"],
  scripts: { test: "test" },
  verify: { append: ["build"] },
});
