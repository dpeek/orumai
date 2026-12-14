import { expect, it } from "@effect/vitest";
import {
  mkdtempDisposableSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isPreviewSlug, previewSlug, previewStore } from "../src/previews.ts";

const record = {
  origin: "https://void.example.org",
  slug: "oru-pv-fix-123-012345abcdef",
  projectId: "proj_jxgrfqpud2wu",
  expiresAt: "2026-12-14T03:00:00.000Z",
};

it("keeps randomized preview names short and recognizable", () => {
  const slug = previewSlug("--Fix/123__a-long-title");
  expect(slug).toMatch(/^oru-pv-fix-123-a-[0-9a-f]{12}$/);
  expect(isPreviewSlug(slug)).toBe(true);
  expect(previewSlug("--Fix/123__a-long-title")).not.toBe(slug);
  expect(previewSlug("!!!")).toMatch(/^oru-pv-app-/);
  for (const name of [
    "../" + record.slug,
    "site",
    "oru-pv-fix-012345abcdef/",
    "oru-pv--012345abcdef",
    "oru-pv-branchname-012345abcdef",
    "oru-pv-foo--bar-012345abcdef",
    "oru-pv-my-app-abcd",
  ])
    expect(isPreviewSlug(name)).toBe(false);
});

it("keeps private, exclusive records across checkouts and scopes by origin", () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "oru-preview-"));
  const dir = join(temp.path, "records");
  const store = previewStore(dir);
  store.save(record);
  expect(() => store.save(record)).toThrow();
  expect(statSync(dir).mode & 0o077).toBe(0);
  expect(statSync(join(dir, record.slug + ".json")).mode & 0o077).toBe(0);
  expect(previewStore(dir).list(record.origin)).toEqual([record]);
  expect(store.list("https://other.example.org")).toEqual([]);
  for (const change of [
    { projectId: "proj_012345abcdef" },
    { origin: "https://other.example.org" },
    { expiresAt: "2026-12-15T03:00:00.000Z" },
  ])
    expect(() => store.remove({ ...record, ...change })).toThrow("changed");
  store.remove(record);
  expect(store.list(record.origin)).toEqual([]);
});

it("rejects corrupted or redirected records before using them", () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "oru-preview-"));
  const store = previewStore(temp.path);
  for (const change of [
    { origin: "http://example.org" },
    { origin: "https://user@example.org" },
    { origin: record.origin + "/other" },
    { slug: "../production" },
    { projectId: "production" },
    { expiresAt: "yesterday" },
  ])
    expect(() => store.save({ ...record, ...change })).toThrow();
  const file = join(temp.path, record.slug + ".json");
  writeFileSync(file, JSON.stringify({ ...record, slug: previewSlug("x") }));
  expect(() => store.list(record.origin)).toThrow("Invalid");
  expect(() => store.remove(record)).toThrow("Invalid");
  writeFileSync(file, JSON.stringify(record));
  symlinkSync(file, join(temp.path, previewSlug("y") + ".json"));
  expect(() => store.list(record.origin)).toThrow("regular");
});
