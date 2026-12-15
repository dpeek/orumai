import {
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { checkTarget, deleteHosted, type Target } from "./hosted.ts";
import { liveRunning, stopLive } from "./live.ts";

export type Share = {
  id: string;
  label: string;
  url: string;
  expiresAt: string;
} & (
  | { mode: "live" }
  | { mode: "deploy"; target: string; destination: Target; remoteId: string }
);

export function summary(record: Share) {
  const { id, label, url, expiresAt, mode } = record;
  return {
    id,
    label,
    url,
    expiresAt,
    mode,
    protected: true,
    ...(record.mode === "deploy" && { target: record.target }),
  };
}

function validate(record: Share, id: string) {
  const url = URL.parse(record?.url);
  const ts = Date.parse(record?.expiresAt);
  const valid =
    record &&
    record.id === id &&
    typeof record.label === "string" &&
    Number.isFinite(ts) &&
    new Date(ts).toISOString() === record.expiresAt &&
    url?.origin === record.url &&
    url.protocol === "https:" &&
    !url.port;
  if (
    valid &&
    record.mode === "live" &&
    /^live-[a-f0-9]{16}$/.test(id) &&
    /^[a-z0-9-]+\.trycloudflare\.com$/.test(url.hostname)
  )
    return record;
  if (
    valid &&
    record.mode === "deploy" &&
    /^oru-\d{10}-[a-f0-9]{16}$/.test(id) &&
    id.split("-")[1] === String(ts / 1000) &&
    /^[a-f0-9]{32}$/.test(record.remoteId) &&
    /^[a-z][a-z0-9-]{0,31}$/.test(record.target) &&
    url.hostname.startsWith(id + "-oru-previews.") &&
    /^oru-[a-z0-9-]+-oru-previews\.[a-z0-9-]+\.workers\.dev$/.test(url.hostname)
  ) {
    checkTarget(record.destination);
    return record;
  }
  throw new Error("Invalid preview record for " + id);
}

// Capture the destination at creation. Switching repositories, targets or
// profiles must never retarget an existing deletion.
export function shareStore(dir = join(homedir(), ".oru", "shares")) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (
    !stat.isDirectory() ||
    (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))
  )
    throw new Error("Expected a private preview directory at " + dir);
  const path = (id: string) => join(dir, id + ".json");
  function get(id: string): Share {
    if (
      !/^(live-[0-9a-f]{16}|oru-\d{10}-[0-9a-f]{16})$/.test(id) ||
      !lstatSync(path(id), { throwIfNoEntry: false })?.isFile()
    )
      throw new Error("No local preview with ID " + id);
    return validate(JSON.parse(readFileSync(path(id), "utf8")), id);
  }
  return {
    dir,
    get,
    list: () =>
      readdirSync(dir)
        .filter((name) => name.endsWith(".json"))
        .map((name) => get(name.slice(0, -5))),
    save(record: Share) {
      validate(record, record.id);
      writeFileSync(path(record.id), JSON.stringify(record) + "\n", {
        mode: 0o600,
        flag: "wx",
      });
    },
    async close(record: Share, remove = deleteHosted, stop = stopLive) {
      const unchanged = () => {
        if (JSON.stringify(get(record.id)) !== JSON.stringify(record))
          throw new Error("Saved preview changed. Refusing cleanup.");
      };
      unchanged();
      if (record.mode === "live") await stop(dir, record.id);
      else await remove(record.destination, record.remoteId);
      unchanged();
      unlinkSync(path(record.id));
    },
    async status(record: Share) {
      if (Date.parse(record.expiresAt) <= Date.now()) return "expired";
      if (record.mode === "live" && !(await liveRunning(dir, record.id)))
        return "stopped";
      return "active";
    },
  };
}
