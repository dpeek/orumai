import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { name, version } from "../package.json";

type Bundle = {
  worker: string;
  accountId: string;
  expiresAt: string;
  access?: { team: string; aud: string };
  assets?: string;
  entry?: string;
};

function checkPath(path: string, name: string) {
  const file = lstatSync(path);
  if (
    name.startsWith(".") ||
    /^(node_modules|package\.json|bun\.lockb?|wrangler\.(jsonc?|toml)|cloudflare\.config\..+|_worker\.js|id_rsa|id_ed25519)$/i.test(
      name,
    ) ||
    /^(credentials|secrets?)(\.|$)/i.test(name) ||
    /\.(pem|key|p12|pfx|sqlite3?|db|sql|map)$/i.test(name) ||
    file.isSymbolicLink()
  )
    throw new Error("Unsafe preview file: " + name);
  return file;
}

function source(path: string, root = process.cwd()) {
  const parts = path.split("/").filter((p) => p && p !== ".");
  if (
    !parts.length ||
    parts.includes("..") ||
    isAbsolute(path) ||
    path.includes("\\")
  )
    throw new Error("Expected a project-relative preview build path.");
  let file = root;
  for (const part of parts) {
    file = join(file, part);
    checkPath(file, part);
  }
  return realpathSync(file);
}

function copyAssets(from: string, to: string, server: Set<string>) {
  mkdirSync(to);
  let count = 0;
  for (const name of readdirSync(from)) {
    // Never let build metadata override the preview's routing or cache policy.
    if ([".vite", ".DS_Store", "_headers", "_redirects"].includes(name))
      continue;
    const path = join(from, name);
    // A server bundle next to index.html is never a downloadable asset.
    if (server.has(path)) continue;
    const file = checkPath(path, name);
    if (file.isDirectory()) count += copyAssets(path, join(to, name), server);
    else if (file.isFile()) {
      copyFileSync(path, join(to, name));
      count++;
    } else throw new Error("Expected a regular preview file: " + name);
  }
  return count;
}

// Follow only literal imports from the built Worker. Never upload the SSR
// directory wholesale, as it may also contain Wrangler config and secrets.
function stageApp(bundle: string, { entry, assets }: Bundle) {
  const server = new Set<string>();
  const modules = ["index.mjs", "edge.mjs"];
  const compatibilityFlags = new Set<string>();
  if (entry === undefined) {
    const main = "app.mjs";
    modules.push(main);
    writeFileSync(
      join(bundle, main),
      assets
        ? "export default { fetch(request, env) { return env.ASSETS.fetch(request); } };"
        : 'export default { fetch() { return new Response("Preparing preview."); } };',
    );
    return { main, server, modules, compatibilityFlags };
  }
  const first = source(entry);
  const root = dirname(first);
  const scanner = new Bun.Transpiler({ loader: "js" });
  function stage(path: string) {
    const id = "app/" + relative(root, path).replaceAll("\\", "/");
    if (server.has(path)) return id;
    if (!/\.m?js$/.test(path) || !lstatSync(path).isFile())
      throw new Error("Use a prebuilt .js or .mjs Worker entry.");
    const code = readFileSync(path, "utf8");
    if (path === first && !scanner.scan(code).exports.includes("default"))
      throw new Error("The preview Worker needs a default export.");
    server.add(path);
    modules.push(id);
    mkdirSync(dirname(join(bundle, id)), { recursive: true });
    writeFileSync(join(bundle, id), code);
    for (const { path: specifier } of scanner.scanImports(code)) {
      if (specifier === "cloudflare:workers") continue;
      if (specifier === "node:async_hooks") {
        compatibilityFlags.add("nodejs_als");
        continue;
      }
      if (!/^\.\.?\/[\w./-]+\.m?js$/.test(specifier))
        throw new Error("Unsupported preview Worker import: " + specifier);
      stage(source(relative(root, join(dirname(path), specifier)), root));
    }
    return id;
  }
  return { main: stage(first), server, modules, compatibilityFlags };
}

export function stageBundle(dir: string, options: Bundle) {
  const expires = Date.parse(options.expiresAt);
  if (!Number.isFinite(expires)) throw new Error("Invalid preview expiry.");
  const { access, assets, entry } = options;
  if ((assets !== undefined || entry !== undefined) && !access)
    throw new Error("Cloudflare Access is required for preview content.");
  if (
    access &&
    (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(access.team) ||
      !/^[a-f0-9]{64}$/.test(access.aud))
  )
    throw new Error("Invalid Cloudflare Access team or audience.");

  // Emit only the preview build output. cf never evaluates project config,
  // resolves imports against the checkout, or runs a project build.
  const root = join(dir, ".cloudflare/output/v1");
  const worker = join(root, "workers/default");
  const bundle = join(worker, "bundle");
  mkdirSync(bundle, { recursive: true });
  copyFileSync(
    new URL("./preview-edge.mjs", import.meta.url),
    join(bundle, "edge.mjs"),
  );
  const app = stageApp(bundle, options);
  writeFileSync(
    join(bundle, "index.mjs"),
    `import { preview } from "./edge.mjs";
import app from ${JSON.stringify("./" + app.main)};
export default preview(app, ${expires}, ${JSON.stringify(access ?? null)});
`,
  );
  if (
    assets !== undefined &&
    !copyAssets(source(assets), join(worker, "assets"), app.server)
  )
    throw new Error("The preview asset directory is empty.");
  writeFileSync(
    join(worker, "worker.config.json"),
    JSON.stringify({
      name: options.worker,
      compatibilityDate: "2026-12-01",
      compatibilityFlags: [...app.compatibilityFlags],
      ...(assets && {
        assets: { runWorkerFirst: true },
        env: { ASSETS: { type: "assets" } },
      }),
      manifest: {
        type: "complete",
        mainModule: "index.mjs",
        modules: Object.fromEntries(
          app.modules.map((id) => [id, { type: "esm" }]),
        ),
      },
    }),
  );
  writeFileSync(
    join(root, "config.json"),
    JSON.stringify({
      producer: { name, version },
      settings: { accountId: options.accountId },
      buildContext: { isPreview: true },
    }),
  );
}
