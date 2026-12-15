// Text imports embed the same starter in the standalone binary and npm CLI.
import readme from "./template/README.md.txt" with { type: "text" };
import html from "./template/index.html.txt" with { type: "text" };
import css from "./template/style.css.txt" with { type: "text" };
import client from "./template/main.ts.txt" with { type: "text" };
import lock from "./template/void.lock.json.txt" with { type: "text" };

const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const web = "bun run --cwd apps/web";

export const webScripts = {
  dev: web + " dev",
  build: web + " build",
  preview: web + " vite preview",
  void: web + " void",
  deploy: web + " void deploy --platform void",
};

export const starter = {
  ".gitignore":
    "node_modules/\ndist/\ncoverage/\n.env\n.env.*\n!.env.example\n",
  "README.md": readme,
  "AGENTS.md": `# Development

- Use Bun at the workspace root. The Void app is in apps/web and shared code is in packages/shared.
- Run \`bun run oru commands --json\` for available commands and \`bun run oru verify\` for checks and a production build.
- Use \`bun run dev\` and \`bun run oru browser guide\` to test the page and its API locally.
- Verify before sharing. Only share review-safe data. Use \`bun run oru preview --live --url <local-origin> --allow <reviewer> --json\` for a running app or \`bun run oru preview --deploy --target <name> --json\` for a snapshot. Confirm the intended account and reviewers before sharing.
- Include the URL, expiry and ID with the evidence. Close with \`bun run oru preview close <id>\` when review ends. See README.md for prerequisites. Keep credentials local.
`,
  "oru.config.ts": `import { defineConfig } from "@orumai/devtools";

export default defineConfig({
  verify: { append: ["build"] },
  preview: {
    assets: "apps/web/dist/client",
    entry: "apps/web/dist/ssr/index.js",
  },
});
`,
  "apps/web/.gitignore":
    ".void/\n.void-wrangler.jsonc\n.cloudflare/\n.wrangler/\n.dev.vars*\n.env*\n!.env.example\n",
  "apps/web/package.json": json({
    name: "@example/web",
    type: "module",
    private: true,
    engines: { node: "^24.22.0 || >=26.12.0" },
    scripts: { dev: "vite", build: "vite build" },
    dependencies: { "@example/shared": "workspace:*" },
    devDependencies: { vite: "8.4.2", void: "1.14.0" },
  }),
  "apps/web/index.html": html,
  "apps/web/src/style.css": css,
  "apps/web/src/main.ts": client,
  "apps/web/void.lock.json": lock,
  "apps/web/void.config.ts": `import { defineConfig } from "void/config";

// Worker runtime. The deployment destination is set by void connect.
export default defineConfig({ target: "cloudflare" });
`,
  "apps/web/vite.config.ts": `import { defineConfig } from "vite";
import { voidPlugin } from "void";

export default defineConfig({ plugins: [voidPlugin()] });
`,
  "apps/web/routes/api/hello.ts": `import { greet } from "@example/shared";
import { defineHandler } from "void";

export const GET = defineHandler((context) => ({
  message: greet(context.req.query("name")),
}));
`,
  "packages/shared/package.json": json({
    name: "@example/shared",
    private: true,
    exports: "./index.ts",
  }),
  "packages/shared/index.ts": `export function greet(name?: string) {
  const visitor = name?.trim().slice(0, 48) || "world";
  return \`Hello, \${visitor}!\`;
}
`,
  "packages/shared/index.test.ts": `import { expect, test } from "bun:test";
import { greet } from "./index.ts";

test("greets a visitor by name", () => {
  expect(greet("  Ada  ")).toBe("Hello, Ada!");
});

test("uses the default greeting when the name is missing or blank", () => {
  expect(greet()).toBe("Hello, world!");
  expect(greet(" ")).toBe("Hello, world!");
});
`,
};
