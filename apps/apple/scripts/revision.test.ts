import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { prepareUpdate } from "./revision.ts";

const project = "apps/apple/Orumai.xcodeproj/project.pbxproj";
const scratch: string[] = [];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const dir of scratch.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function health(sha: unknown, extra: object = {}, status = 200) {
  const response = vi.fn(async () =>
    Response.json({ ok: true, versionId: "worker", sha, ...extra }, { status }),
  );
  vi.stubGlobal("fetch", response);
  return response;
}

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_ALLOW_PROTOCOL: "file",
    },
    encoding: "utf8",
  }).trim();
}

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "orumai update "));
  scratch.push(dir);
  const root = join(dir, "local");
  const remote = join(dir, "published");
  for (const repo of [root, remote])
    git(dir, "init", "--quiet", "--template=", "--initial-branch=main", repo);
  git(root, "remote", "add", "origin", remote);
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  function write(file: string, value: string) {
    const path = join(remote, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, value);
  }
  function commit(stage = true) {
    if (stage) git(remote, "add", ".");
    git(
      remote,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.test",
      "commit",
      "-qm",
      "fixture",
    );
    return git(remote, "rev-parse", "HEAD");
  }
  return { dir, root, remote, write, commit };
}

it("selects the published Apple subtree, preserves local edits and checks upgrade ancestry", async () => {
  const { dir, root, remote, write, commit } = fixture();
  write(project, "old");
  write("apps/apple/Info.plist", "<string>$(ORUMAI_SOURCE_DIGEST)</string>");
  const old = commit();
  write(project, "published");
  write("apps/apple/Sources/App.swift", "checked in");
  write("apps/apple/.gitattributes", "*.swift filter=fixture");
  write("apps/web/unrelated", "not needed");
  const published = commit();
  git(remote, "tag", "ignored", published);
  write(project, "newer than production");
  const next = commit();

  writeFileSync(join(root, "pending"), "local edits");
  git(root, "add", "pending");
  const before = git(root, "status", "--porcelain");
  vi.stubEnv("GIT_DIR", join(root, ".git"));
  const config = join(dir, "config");
  const hooks = join(dir, "hooks");
  mkdirSync(hooks);
  writeFileSync(join(hooks, "reference-transaction"), "#!/bin/sh\nexit 1\n", {
    mode: 0o755,
  });
  writeFileSync(
    config,
    `[core]\n\thooksPath = ${hooks}\n[filter "fixture"]\n\tsmudge = false\n\trequired = true\n`,
  );
  vi.stubEnv("GIT_CONFIG_GLOBAL", config);
  const check = health(published);
  const update = await prepareUpdate(root, dir);
  expect(check).toHaveBeenCalledWith(
    "https://orumai.app/api/health",
    expect.objectContaining({ cache: "no-store", redirect: "error" }),
  );
  expect(update.revision).toBe(published);
  expect(update.isAncestor(old)).toBe(true);
  expect(update.isAncestor(published)).toBe(true);
  expect(update.isAncestor(next)).toBe(false);
  expect(update.isAncestor("1".repeat(40))).toBe(false);
  expect(update.isAncestor("HEAD")).toBe(false);
  const { appleDir } = update;
  expect(
    readFileSync(join(appleDir, "Orumai.xcodeproj/project.pbxproj"), "utf8"),
  ).toBe("published");
  expect(readFileSync(join(appleDir, "Sources/App.swift"), "utf8")).toBe(
    "checked in",
  );
  expect(readdirSync(dirname(appleDir))).toEqual(["apple"]);
  expect(git(root, "status", "--porcelain")).toBe(before);
  expect(readFileSync(join(root, "pending"), "utf8")).toBe("local edits");
  expect(existsSync(join(root, ".git/FETCH_HEAD"))).toBe(false);
  expect(git(root, "for-each-ref")).toBe("");
});

it("rejects unavailable, malformed or unconfirmed health before consulting Git", async () => {
  for (const sha of [
    undefined,
    null,
    [],
    "HEAD",
    "abc",
    "a".repeat(41),
    "z".repeat(40),
  ]) {
    health(sha);
    await expect(prepareUpdate("/missing", "/missing")).rejects.toThrow(
      "did not confirm",
    );
  }
  const sha = "a".repeat(40);
  for (const invalid of [
    { ok: false },
    { versionId: "" },
    { versionId: 123 },
  ]) {
    health(sha, invalid);
    await expect(prepareUpdate("/missing", "/missing")).rejects.toThrow(
      "did not confirm",
    );
  }
  health(sha, {}, 503);
  await expect(prepareUpdate("/missing", "/missing")).rejects.toThrow(
    "HTTP 503",
  );
});

it("rejects a revision published only on a different branch", async () => {
  const { dir, root, remote, write, commit } = fixture();
  write(project, "on main");
  commit();
  git(remote, "switch", "-qc", "other");
  write(project, "off main");
  health(commit());
  // Possession of the object via local alternates is insufficient.
  git(root, "fetch", "--quiet", "origin", "other");
  await expect(prepareUpdate(root, dir)).rejects.toThrow("not on origin/main");
});

it("borrows up-to-date local objects without fetching tags or changing checkout refs", async () => {
  const { dir, root, remote, write, commit } = fixture();
  write(project, "project");
  write("apps/apple/Info.plist", "$(ORUMAI_SOURCE_DIGEST)");
  const published = commit();
  git(remote, "tag", "no-fetch", published);
  git(root, "fetch", "--quiet", "--no-tags", "origin", "main");
  const refs = git(root, "for-each-ref");
  const fetchHead = readFileSync(join(root, ".git/FETCH_HEAD"), "utf8");
  health(published);
  const { appleDir } = await prepareUpdate(root, dir);
  const repo = join(appleDir, "../../../repository.git");
  expect(git(repo, "count-objects", "-v")).toContain("alternate: ");
  expect(git(repo, "for-each-ref", "refs/tags")).toBe("");
  expect(git(root, "for-each-ref")).toBe(refs);
  expect(readFileSync(join(root, ".git/FETCH_HEAD"), "utf8")).toBe(fetchHead);
});

it("explains when production still predates the native project", async () => {
  const { dir, root, write, commit } = fixture();
  write("apps/apple/Info.plist", "legacy");
  health(commit());
  await expect(prepareUpdate(root, dir)).rejects.toThrow("Xcode project");
  write(project, "legacy project");
  health(commit());
  await expect(prepareUpdate(root, dir)).rejects.toThrow(
    "predates source-based updates",
  );
});

it.each(["symlink", "submodule"])(
  "rejects a %s before checkout",
  async (kind) => {
    const { dir, root, remote, write, commit } = fixture();
    write(project, "published");
    const base = commit();
    if (kind === "symlink")
      symlinkSync("../../outside", join(remote, "apps/apple/link"));
    else
      git(
        remote,
        "update-index",
        "--add",
        "--cacheinfo",
        `160000,${base},apps/apple/module`,
      );
    health(commit(kind === "symlink"));
    await expect(prepareUpdate(root, dir)).rejects.toThrow(
      "symlink or submodule",
    );
  },
);
