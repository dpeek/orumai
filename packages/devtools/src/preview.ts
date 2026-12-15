import { randomBytes } from "node:crypto";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import type { ProjectConfig } from "./config.ts";
import { loadTarget, startHosted } from "./hosted.ts";
import { startLive, stopLive } from "./live.ts";
import { shareStore, summary, type Share } from "./shares.ts";

const help = [
  "oru preview [label] --live --url http://127.0.0.1:5173 --allow reviewer@example.com [--ttl 2h]",
  "oru preview [label] --deploy --target <name> [--dir dist] [--entry worker.mjs] [--ttl 24h]",
  "oru preview list | close <id> | clean",
  "",
  "Use --json for automation. TTL accepts 1m through 168h. Set defaults in oru.config.ts under preview.",
  "Live shares a loopback HTTP server. Repeat --allow for email PIN reviewers. Keep the server running.",
  "Deploy uploads built assets or a standalone Worker to a named Access target in ~/.oru/preview-targets.json.",
  "List and clean use this user's local records across projects. Clean removes expired or stopped previews.",
];

export function lifetime(ttl: string) {
  const match = /^([1-9]\d{0,4})(h|m)$/.exec(ttl);
  const minutes = match && Number(match[1]) * (match[2] === "h" ? 60 : 1);
  if (!minutes || minutes > 10080)
    throw new Error("Use a preview lifetime from 1m to 168h.");
  return minutes * 60;
}

export async function runPreview(
  args: string[],
  config: ProjectConfig["preview"] = {},
  app?: string,
) {
  const { values: v, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      live: { type: "boolean" },
      deploy: { type: "boolean" },
      ttl: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      url: { type: "string" },
      allow: { type: "string", multiple: true },
      target: { type: "string" },
      dir: { type: "string" },
      entry: { type: "string" },
      platform: { type: "string" },
    },
  });
  const [action, id] = positionals;
  if (v.help) {
    console.log(help.join("\n"));
    if (app)
      console.log(
        "Void projects can also use oru preview [label | list | close <slug> | clean] --platform https://host.",
      );
    return;
  }
  const management = ["list", "close", "clean"].includes(action ?? "");
  const legacy =
    v.platform !== undefined ||
    (!v.live &&
      !v.deploy &&
      app &&
      (!management || (action === "close" && id?.startsWith("oru-pv-"))));
  if (legacy) {
    if (!app)
      throw new Error("This project has no Void app. Use --live or --deploy.");
    const { runVoid } = await import("./void.ts");
    return runVoid(app, "preview", args);
  }
  const report = (data: unknown, text: string) =>
    console.log(v.json ? JSON.stringify(data) : text);
  const store = shareStore();
  if (management) {
    if (
      Object.keys(v).some((key) => key !== "json") ||
      positionals.length !== (action === "close" ? 2 : 1)
    )
      throw new Error(help[2]);
    if (action === "list") {
      const rows = await Promise.all(
        store.list().map(async (record) => ({
          ...summary(record),
          status: await store.status(record),
        })),
      );
      return report(
        { previews: rows },
        rows
          .map((row) =>
            [
              row.id,
              row.label,
              row.target ?? row.mode,
              row.status,
              row.expiresAt,
              row.url,
            ].join("  "),
          )
          .join("\n") || "No local previews.",
      );
    }
    if (action === "close" && id) {
      await store.close(store.get(id));
      return report({ removed: [id] }, "Closed " + id);
    }
    const removed: string[] = [];
    const failures: string[] = [];
    for (const record of store.list()) {
      try {
        if ((await store.status(record)) === "active") continue;
        await store.close(record);
        removed.push(record.id);
      } catch (error) {
        failures.push(record.id + " " + String(error));
      }
    }
    if (failures.length)
      throw new Error(
        "Cleanup incomplete. Failed records retained for retry.\n" +
          failures.join("\n"),
      );
    return report(
      { removed },
      removed.length ? "Removed " + removed.join(", ") : "No expired previews.",
    );
  }
  if (
    positionals.length > 1 ||
    Boolean(v.live) === Boolean(v.deploy) ||
    (v.live &&
      [v.dir, v.entry, v.target].some((value) => value !== undefined)) ||
    (v.deploy && (v.allow || v.url !== undefined))
  )
    throw new Error(
      "Choose one preview mode with matching options. Run oru preview --help.",
    );
  const label = action ?? basename(process.cwd());
  if (!label.trim() || label.length > 100 || /[\p{Cc}]/u.test(label))
    throw new Error("Choose a short printable preview label.");
  const seconds =
    Math.floor(Date.now() / 1000) + lifetime(v.ttl ?? (v.live ? "2h" : "24h"));
  const expiresAt = new Date(seconds * 1000).toISOString();
  const nonce = randomBytes(8).toString("hex");
  const key = (v.live ? "live-" : "oru-" + seconds + "-") + nonce;
  let record: Share | undefined;
  if (v.live) {
    const origin =
      v.url ??
      process.env.ORU_PREVIEW_URL ??
      config.origin ??
      process.env.ORUMAI_SESSION_URL;
    const allow =
      v.allow ?? process.env.ORU_PREVIEW_ALLOW?.split(",") ?? config.allow;
    if (!origin || !allow?.length)
      throw new Error("Share a dedicated local server with --url and --allow.");
    const url = await startLive({
      stateDir: store.dir,
      id: key,
      origin,
      allow: [...allow],
      expiresAt,
    });
    record = { mode: "live", id: key, label, url, expiresAt };
    try {
      store.save(record);
    } catch (error) {
      await stopLive(store.dir, key);
      throw error;
    }
  } else {
    if (
      !v.target &&
      config.target &&
      process.env.ORU_PREVIEW_TARGET &&
      config.target !== process.env.ORU_PREVIEW_TARGET
    )
      throw new Error(
        "Project and environment preview targets differ. Choose explicitly with --target.",
      );
    const target = v.target ?? config.target ?? process.env.ORU_PREVIEW_TARGET;
    if (!target)
      throw new Error("Select a named preview destination with --target.");
    const destination = loadTarget(target);
    // Explicit paths replace both defaults so changing the site never silently includes another Worker.
    const explicit = v.dir !== undefined || v.entry !== undefined;
    const assets = explicit ? v.dir : config.assets;
    const entry = explicit ? v.entry : config.entry;
    try {
      await startHosted(
        destination,
        key,
        { assets, entry, expiresAt },
        (remoteId, url) => {
          const created: Share = {
            mode: "deploy",
            id: key,
            label,
            url,
            expiresAt,
            target,
            destination,
            remoteId,
          };
          store.save(created);
          record = created;
        },
      );
    } catch (error) {
      if (record) {
        try {
          await store.close(record);
        } catch {
          console.error("[oru] Cleanup failed. Retry oru preview close " + key);
        }
      }
      throw error;
    }
  }
  if (!record) throw new Error("Missing Cloudflare preview ID.");
  report(
    summary(record),
    "Protected preview  " +
      record.url +
      "\nExpires  " +
      expiresAt +
      "\nClose  oru preview close " +
      key,
  );
}
