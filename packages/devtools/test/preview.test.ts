import { expect, it, vi } from "@effect/vitest";
import { mkdtempDisposableSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { resolveCommands } from "../src/commands.ts";
import {
  checkLogin,
  deleteHosted,
  previewUrls,
  startHosted,
} from "../src/hosted.ts";
import { lifetime, runPreview } from "../src/preview.ts";
import { shareStore, summary, type Share } from "../src/shares.ts";

const target = {
  accountId: "a".repeat(32),
  workerId: "b".repeat(32),
  team: "team",
  profile: "work",
  aud: "c".repeat(64),
};
const id = "oru-1999999999-0000000000000000";
const suffix = "-oru-previews.team.workers.dev";
const url = "https://" + id + suffix;
const alias = "https://01234567" + suffix;
const result = {
  type: "preview",
  version: 1,
  preview_id: "d".repeat(32),
  preview_name: id,
  preview_urls: [url],
  deployment_id: "01234567-abcd",
  deployment_urls: [alias],
};
const record: Share = {
  mode: "deploy",
  id,
  label: "test",
  url,
  expiresAt: new Date(1999999999000).toISOString(),
  target: "work",
  destination: target,
  remoteId: result.preview_id,
};

it("discovers both modes in projects without Void and validates preview settings", () => {
  const project = resolveCommands(
    { void: false, preview: { assets: "dist", target: "work" } },
    {},
  );
  expect(project.description.commands).toContain("preview");
  expect(project.description.commands).not.toContain("deploy");
  expect(project.description.preview).toMatchObject({
    modes: ["live", "deploy"],
    target: "work",
  });
  expect(() => resolveCommands({ preview: { allow: [] } }, {})).toThrow(
    "allow",
  );
  expect(() =>
    resolveCommands(
      { preview: { assets: "dist", unrecognised: 1 } as { assets: string } },
      {},
    ),
  ).toThrow("unrecognised");
  expect(lifetime("1m")).toBe(60);
  expect(lifetime("168h")).toBe(604800);
  for (const value of ["1", "0h", "1.5m", "169h", "10081m", "2d"])
    expect(() => lifetime(value)).toThrow();
});

it("rejects mixed modes and creation arguments on management commands", async () => {
  for (const args of [
    ["--live", "--deploy"],
    ["--deploy", "--allow", "user@example.com"],
    ["--live", "--dir", "dist"],
    ["close", "../x"],
    ["clean", "--ttl", "1h"],
    ["list", "--deploy"],
  ])
    await expect(runPreview(args)).rejects.toThrow();
});

it("requires the configured Access audience and both exact aliases", async () => {
  const login =
    "https://team.cloudflareaccess.com/cdn-cgi/access/login/" +
    new URL(url).hostname +
    "?kid=" +
    target.aud;
  await checkLogin(url, target, async () => Response.redirect(login));
  for (const location of [
    login.replace("team.", "other."),
    login + "1",
    login.replace("https:", "http:"),
    login.replace(id, "other"),
  ])
    await expect(
      checkLogin(url, target, async () => Response.redirect(location)),
    ).rejects.toThrow("Access");
  await expect(
    checkLogin(url, target, async () => new Response("public")),
  ).rejects.toThrow("Access");
  for (const change of [
    { deployment_urls: [] },
    { preview_urls: [url, "https://extra.example.org"] },
    { preview_name: "other" },
    { preview_id: "f".repeat(32) },
  ]) {
    expect(() =>
      previewUrls(
        JSON.stringify({ ...result, ...change }),
        id,
        suffix,
        result.preview_id,
      ),
    ).toThrow("identity");
  }
});

it("checks the parent and both anonymous URLs before and after the isolated upload", async () => {
  using site = mkdtempDisposableSync(join(process.cwd(), "oru-site-"));
  writeFileSync(join(site.path, "index.html"), "synthetic");
  const parent = {
    name: "oru-previews",
    id: target.workerId,
    subdomain: {
      enabled: false,
      previews_enabled: true,
      preview_url_suffix: suffix,
    },
  };
  const events: string[] = [];
  const cf = async (_: typeof target, cwd: string, args: string[]) => {
    if (args[0] === "workers") return JSON.stringify(parent);
    expect(args).toEqual([
      "previews",
      "deploy",
      "--prebuilt",
      "--preview-name",
      id,
    ]);
    const config = JSON.parse(
      readFileSync(
        join(cwd, ".cloudflare/output/v1/workers/default/worker.config.json"),
        "utf8",
      ),
    );
    events.push(config.assets ? "upload" : "probe");
    return JSON.stringify(result);
  };
  const create = (verify: (value: string) => Promise<void>) =>
    startHosted(
      target,
      id,
      {
        assets: relative(process.cwd(), site.path),
        expiresAt: record.expiresAt,
      },
      () => events.push("save"),
      cf,
      verify,
    );
  await expect(
    create(async (value) => {
      if (value === alias) throw new Error("public");
    }),
  ).rejects.toThrow("public");
  expect(events).toEqual(["probe", "save"]);
  events.length = 0;
  expect(
    await create(async (value) => {
      events.push(value);
    }),
  ).toBe(url);
  expect(events).toEqual(["probe", "save", url, alias, "upload", url, alias]);
  events.length = 0;
  parent.id = "e".repeat(32);
  await expect(create(async () => {})).rejects.toThrow("dedicated");
  expect(events).toEqual([]);
});

it("closes by recorded immutable IDs, keeps failures and declines changed records", async () => {
  using root = mkdtempDisposableSync(join(tmpdir(), "oru-shares-"));
  const store = shareStore(join(root.path, "shares"));
  store.save(record);
  expect(summary(record)).not.toHaveProperty("destination");
  const remove = vi.fn(async () => {
    throw new Error("offline");
  });
  await expect(
    store.close({ ...record, remoteId: "f".repeat(32) }, remove),
  ).rejects.toThrow("changed");
  expect(remove).not.toHaveBeenCalled();
  await expect(store.close(record, remove)).rejects.toThrow("offline");
  expect(store.list()).toEqual([record]);
  await store.close(record, async (dest, remoteId) => {
    await deleteHosted(dest, remoteId, async (profile, _cwd, args) => {
      expect(profile).toEqual(target);
      expect(args).toEqual([
        "previews",
        "delete",
        result.preview_id,
        "--worker",
        target.workerId,
        "--force",
      ]);
      throw new Error("[10025] Preview not found.");
    });
  });
  expect(store.list()).toEqual([]);
});
