import { randomBytes } from "node:crypto";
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

export type Preview = {
  origin: string;
  slug: string;
  projectId: string;
  expiresAt: string;
};

export function previewSlug(label: string) {
  const name = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-/, "")
    .slice(0, 9)
    .replace(/-$/, "");
  return `oru-pv-${name || "app"}-${randomBytes(6).toString("hex")}`;
}

export function isPreviewSlug(value: string) {
  return (
    typeof value === "string" &&
    value.length <= 29 &&
    /^oru-pv-[a-z0-9]+(?:-[a-z0-9]+)*-[0-9a-f]{12}$/.test(value)
  );
}

function checkOrigin(origin: string) {
  if (
    typeof origin !== "string" ||
    !origin.startsWith("https://") ||
    URL.parse(origin)?.origin !== origin
  )
    throw new Error("Expected an HTTPS platform origin.");
}

function validate(record: Preview, slug: string) {
  if (
    !record ||
    !isPreviewSlug(slug) ||
    record.slug !== slug ||
    typeof record.projectId !== "string" ||
    !/^proj_[a-z0-9]+$/.test(record.projectId) ||
    typeof record.expiresAt !== "string" ||
    !Number.isFinite(Date.parse(record.expiresAt)) ||
    new Date(record.expiresAt).toISOString() !== record.expiresAt
  )
    throw new Error("Invalid Void preview record.");
  checkOrigin(record.origin);
  return record;
}

// A checkout (including a disposable worktree) must never supply deletion records.
export function previewStore(dir = join(homedir(), ".oru", "previews")) {
  const path = (slug: string) => join(dir, slug + ".json");
  function prepare() {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (!lstatSync(dir).isDirectory())
      throw new Error("Expected a private preview directory.");
  }
  function read(slug: string): Preview {
    const file = path(slug);
    if (!lstatSync(file).isFile())
      throw new Error("Expected a regular preview file.");
    return validate(JSON.parse(readFileSync(file, "utf8")), slug);
  }
  return {
    save(record: Preview) {
      validate(record, record.slug);
      prepare();
      writeFileSync(path(record.slug), JSON.stringify(record) + "\n", {
        flag: "wx",
        mode: 0o600,
      });
    },
    list(origin: string): Preview[] {
      checkOrigin(origin);
      prepare();
      return readdirSync(dir)
        .filter((name) => name.endsWith(".json"))
        .map((name) => read(name.slice(0, -5)))
        .filter((record) => record.origin === origin);
    },
    remove(record: Preview) {
      validate(record, record.slug);
      prepare();
      const saved = read(record.slug);
      if (
        saved.projectId !== record.projectId ||
        saved.origin !== record.origin ||
        saved.expiresAt !== record.expiresAt
      )
        throw new Error("The saved preview changed.");
      unlinkSync(path(record.slug));
    },
  };
}
