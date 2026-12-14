import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  type Preview,
  previewSlug,
  previewStore,
  isPreviewSlug,
} from "./previews.ts";
import {
  checkLink,
  connection,
  originOf,
  voidClient,
  type Link,
  type Project,
} from "./void-client.ts";

type Command = "deploy" | "preview";
const usage = {
  deploy: "oru deploy [--project slug] [--platform https://host] [--json]",
  preview:
    "oru preview [label] [--ttl 24h] [--platform https://host] [--json]\n       oru preview list | close <slug> | clean [--platform https://host] [--json]",
};

export function destination(
  app: string,
  platform?: string,
  env: NodeJS.ProcessEnv = process.env,
) {
  const saved = connection(app);
  const selected = platform ?? env.VOID_API_URL ?? saved?.platformUrl;
  if (!selected)
    throw new Error(
      "Supply --platform https://host on first use or connect with void connect.",
    );
  const origin = originOf(selected);
  if (
    (saved && saved.platformUrl !== origin) ||
    (env.VOID_API_URL && originOf(env.VOID_API_URL) !== origin)
  )
    throw new Error(
      "The requested platform conflicts with the saved connection or VOID_API_URL.",
    );
  if (env.VOID_TOKEN && !env.VOID_API_URL)
    throw new Error("Set a matching VOID_API_URL when using VOID_TOKEN.");
  return { origin, saved };
}

export function ttlHours(ttl: string) {
  if (!/^[1-9]\d{0,2}h$/.test(ttl) || parseInt(ttl, 10) > 168)
    throw new Error("Use a preview lifetime from 1h to 168h.");
  return parseInt(ttl, 10);
}

type Client = ReturnType<typeof voidClient>;
type Store = ReturnType<typeof previewStore>;

export function closePreview(client: Client, store: Store, record: Preview) {
  using temp = mkdtempDisposableSync(join(tmpdir(), "oru-close-"));
  const project = client.list(temp.path).find((p) => p.slug === record.slug);
  if (!project || project.role !== "owner" || !isPreviewSlug(record.slug))
    throw new Error("Cannot confirm ownership of preview " + record.slug);
  const linked = client.link(temp.path, record.slug);
  if (
    linked.projectId !== record.projectId ||
    linked.platformUrl !== record.origin ||
    linked.slug !== record.slug
  )
    throw new Error(
      "The linked preview identity has changed. Refusing to delete " +
        record.slug,
    );
  client.remove(temp.path);
  store.remove(record);
}

function clean(client: Client, store: Store, records: Preview[]) {
  const removed: string[] = [];
  const failures: string[] = [];
  for (const record of records) {
    try {
      closePreview(client, store, record);
      removed.push(record.slug);
    } catch (error) {
      failures.push(record.slug + " — " + String(error));
    }
  }
  if (failures.length)
    throw new Error(
      "Cleanup incomplete. Retained records for retry.\n" + failures.join("\n"),
    );
  return removed;
}

function target(projects: Project[], slug: string) {
  const project = projects.find((p) => p.slug === slug);
  if (!project) throw new Error("Void project unavailable: " + slug);
  return project;
}

// Deploy a snapshot by immutable ID. Passing --project in the original app
// could recreate a deleted slug or overwrite its link during concurrent cleanup.
export function previewWorkspace(app: string, dir: string) {
  const source = resolve(app);
  const root = process.cwd();
  if (relative(root, source).split(/[\\/]/).includes(".."))
    throw new Error("Preview app must stay inside the workspace.");
  const workspace = join(dir, "work");
  const dest = join(workspace, relative(root, source));
  const ignored = new Set([
    ".git",
    ".void",
    ".cloudflare",
    ".wrangler",
    "dist",
    "coverage",
    "node_modules",
    ".void-wrangler.jsonc",
  ]);
  const omit = (name: string) =>
    ignored.has(name) || /^(\.env|\.dev\.vars)($|\.)/.test(name);
  mkdirSync(dest, { recursive: true });
  cpSync(source, dest, {
    recursive: true,
    filter: (file) => file === source || !omit(basename(file)),
  });
  if (existsSync(join(source, "node_modules")))
    symlinkSync(
      join(source, "node_modules"),
      join(dest, "node_modules"),
      "junction",
    );
  // Keep normal workspace resolution for shared packages, tooling and config.
  for (let child = source; child !== root; child = dirname(child)) {
    const parent = dirname(child);
    for (const name of readdirSync(parent)) {
      if (name === basename(child) || (omit(name) && name !== "node_modules"))
        continue;
      symlinkSync(
        join(parent, name),
        join(workspace, relative(root, parent), name),
      );
    }
  }
  mkdirSync(join(dest, ".void"));
  copyFileSync(
    join(dir, ".void/project.json"),
    join(dest, ".void/project.json"),
  );
  return dest;
}

export async function runVoid(app: string, command: Command, args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      platform: { type: "string" },
      project: { type: "string" },
      ttl: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log("Usage: " + usage[command]);
    console.log(
      command === "preview"
        ? "Create an isolated protected project. Use list, close <slug> or clean to manage local previews. Lifetime 1h–168h. Cleanup runs on the next preview or scheduled clean."
        : "Deploy to a private Void project. Set --project on first use. A missing project will be created.",
    );
    return;
  }
  const preview = command === "preview";
  const [action, arg] = positionals;
  const management =
    preview && ["list", "close", "clean"].includes(action ?? "");
  if (
    (!preview && (positionals.length || values.ttl !== undefined)) ||
    (preview &&
      (values.project !== undefined ||
        (management && values.ttl !== undefined) ||
        (action === "close"
          ? positionals.length !== 2
          : positionals.length > 1)))
  )
    throw new Error("Usage: " + usage[command]);

  const { origin, saved } = destination(app, values.platform);
  const report = (data: unknown, text: string) =>
    console.log(values.json ? JSON.stringify(data) : text);
  const store = previewStore();
  const records = preview ? store.list(origin) : [];
  if (management && action === "list") {
    report(
      records,
      records.map((p) => p.slug + "  expires " + p.expiresAt).join("\n") ||
        "No local previews.",
    );
    return;
  }
  const client = voidClient(app, origin);
  const expired = records.filter(
    (record) => Date.parse(record.expiresAt) <= Date.now(),
  );
  if (management) {
    const batch =
      action === "close" ? records.filter((p) => p.slug === arg) : expired;
    if (action === "close" && !batch.length)
      throw new Error("No local preview with that slug on this platform.");
    if (batch.length && process.stdin.isTTY) {
      using scratch = mkdtempDisposableSync(join(tmpdir(), "oru-connect-"));
      client.connect(scratch.path);
    }
    const removed = clean(client, store, batch);
    report(
      { removed },
      removed.length ? "Removed " + removed.join(", ") : "No expired previews.",
    );
    return;
  }

  const hours = ttlHours(values.ttl ?? "24h");
  const slug = preview
    ? previewSlug(action ?? basename(process.cwd()))
    : (values.project ?? saved?.slug);
  if (!slug || !/^[a-z0-9](?:[a-z0-9-]{0,54}[a-z0-9])?$/.test(slug))
    throw new Error("Supply a valid Void project slug with --project.");
  if (
    !preview &&
    (slug.startsWith("oru-pv-") ||
      (saved?.slug && saved.slug !== slug) ||
      (process.env.VOID_PROJECT && process.env.VOID_PROJECT !== slug))
  )
    throw new Error(
      "Deploy target conflicts with a saved project, VOID_PROJECT or reserved preview name.",
    );

  using temp = mkdtempDisposableSync(join(tmpdir(), "oru-void-"));
  // Refresh a previously linked connection in isolation so even preview setup
  // can't overwrite the app's production link.
  client.connect(saved?.projectId ? temp.path : app);
  if (expired.length) {
    try {
      clean(client, store, expired);
    } catch (error) {
      console.error("[oru]", String(error));
    }
  }
  const existing = client.list(app).find((p) => p.slug === slug);
  if (preview && existing)
    throw new Error("Preview slug collision. Retry with a fresh name.");
  if (!preview && saved?.projectId && !existing)
    throw new Error(
      "Linked project is unavailable. Check your account and project access.",
    );
  console.error("[oru] " + command + " " + slug + " on " + origin);
  let link: Link;
  let record: Preview | undefined;
  if (!existing) {
    // Void 1.14 creates projects on first deploy. Publish a harmless placeholder
    // before sending any application code to an unverified destination.
    mkdirSync(join(temp.path, "site"));
    writeFileSync(join(temp.path, "site/index.html"), "Preparing deployment.");
    try {
      link = client.stage(temp.path, slug);
    } finally {
      const staged = connection(temp.path);
      if (
        preview &&
        staged?.slug === slug &&
        staged.platformUrl === origin &&
        staged.projectId
      ) {
        record = {
          origin,
          slug,
          projectId: staged.projectId,
          expiresAt: new Date(Date.now() + hours * 3600000).toISOString(),
        };
        store.save(record);
        console.error(
          "[oru] To remove this preview run oru preview close " + slug,
        );
      }
    }
  } else {
    link = saved?.projectId
      ? checkLink(app, origin, slug)
      : client.link(temp.path, slug);
  }
  const project = existing ?? target(client.list(app), slug);
  await client.verify(app, link, project);
  if (
    !preview &&
    !saved?.projectId &&
    client.link(app, slug).projectId !== link.projectId
  )
    throw new Error("Void project changed while linking.");
  const cwd = preview ? previewWorkspace(app, temp.path) : app;
  console.error("[oru] Access verified. Publishing " + slug);
  client.publish(cwd, link);
  const published = target(client.list(app), slug);
  await client.verify(app, link, published);
  report(
    {
      origin,
      slug,
      url: published.url,
      protected: true,
      ...(record ? { expiresAt: record.expiresAt } : {}),
    },
    "Protected " +
      command +
      "  " +
      published.url +
      (record ? "\nExpires  " + record.expiresAt : ""),
  );
}
