import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { devPort, snapshot } from "./build.ts";
import {
  activate,
  checkUpdate,
  installPaths,
  rollback,
  temporary,
} from "./install.ts";

function fixture(dir: string) {
  const paths = installPaths(dir);
  const { target, previous } = paths;
  const version = (path: string) => readFileSync(join(path, "version"), "utf8");
  const ops = {
    inspect(path: string, allowExpired: boolean) {
      const value = version(path);
      if (value === "foreign" || (value === "expired" && !allowExpired))
        throw new Error("Invalid app");
    },
    stopped(_path: string) {},
    move(from: string, to: string, exchange: boolean) {
      expect(existsSync(to)).toBe(exchange);
      const swap = join(dir, "swap");
      if (exchange) renameSync(to, swap);
      renameSync(from, to);
      if (exchange) renameSync(swap, from);
    },
  };
  const install = (value: string) =>
    temporary(dir, (stage) => {
      const app = join(stage, "Orumai.app");
      mkdirSync(app);
      writeFileSync(join(app, "version"), value);
      activate(paths, app, ops);
    });
  const versions = () => [target, previous].filter(existsSync).map(version);
  return { paths, ops, install, versions };
}

it("keeps one previous app and can undo a rollback", () => {
  temporary(tmpdir(), (dir) => {
    const { paths, ops, install, versions } = fixture(dir);
    install("one");
    expect(() => rollback(paths, ops)).toThrow("No previous");
    install("two");
    install("three");
    expect(versions()).toEqual(["three", "two"]);
    rollback(paths, ops);
    expect(versions()).toEqual(["two", "three"]);
    rollback(paths, ops);
    expect(versions()).toEqual(["three", "two"]);
  });
});

it.each([false, true])(
  "restores both paths after a failed swap (has backup %s)",
  (backup) => {
    temporary(tmpdir(), (dir) => {
      const { paths, ops, install, versions } = fixture(dir);
      if (backup) install("old");
      install("current");
      const before = versions();
      const move = ops.move;
      ops.move = (from, to, exchange) => {
        if (to === paths.target) throw new Error("Swap failed");
        move(from, to, exchange);
      };
      expect(() => install("new")).toThrow("Swap failed");
      expect(versions()).toEqual(before);
      expect(readdirSync(dir).sort()).toEqual([
        ".orumai-rollback",
        "Orumai.app",
      ]);
    });
  },
);

it("refuses invalid, expired or running replacements without losing the backup", () => {
  temporary(tmpdir(), (dir) => {
    const { paths, ops, install, versions } = fixture(dir);
    install("one");
    install("two");
    expect(() => install("foreign")).toThrow("Invalid app");
    expect(() => install("expired")).toThrow("Invalid app");
    ops.stopped = (path) => {
      if (path === paths.target) throw new Error("Still running");
    };
    expect(() => install("three")).toThrow("Still running");
    expect(() => rollback(paths, ops)).toThrow("Still running");
    expect(versions()).toEqual(["two", "one"]);
    writeFileSync(join(paths.previous, "version"), "expired");
    expect(() => rollback(paths, ops)).toThrow("Invalid app");
    expect(versions()).toEqual(["two", "expired"]);
  });
});

it.each(["target", "previous"] as const)("rejects a symlink at %s", (key) => {
  temporary(tmpdir(), (dir) => {
    const { paths, install } = fixture(dir);
    if (key === "previous") install("one");
    symlinkSync(dir, paths[key]);
    expect(() => install("two")).toThrow("Expected a directory");
  });
});

it("requires a newer descendant to replace locally changed sources", () => {
  const local = { revision: "local-abc", digest: "edited" };
  const next = { revision: "def", digest: "published" };
  expect(() => checkUpdate(local, next, () => false)).toThrow("overwrite");
  expect(() =>
    checkUpdate(local, { ...next, revision: "abc" }, () => true),
  ).toThrow("overwrite");
  checkUpdate(local, next, (sha) => sha === "abc");
  checkUpdate(local, { ...next, digest: local.digest }, () => false);
});

it("copies and fingerprints native inputs, ignoring local products and rejecting links", () => {
  temporary(tmpdir(), (dir) => {
    const file = join(dir, "Sources/App.swift");
    mkdirSync(join(dir, "Sources"));
    writeFileSync(file, "one");
    const first = join(dir, "first");
    const digest = snapshot(dir, first);
    mkdirSync(join(dir, "dist"));
    writeFileSync(join(dir, "dist/product"), "ignored");
    expect(snapshot(dir, join(dir, "second"))).toBe(digest);
    writeFileSync(file, "two");
    expect(snapshot(dir, join(dir, "third"))).not.toBe(digest);
    expect(readFileSync(join(first, "Sources/App.swift"), "utf8")).toBe("one");
    symlinkSync(file, join(dir, "Sources/link"));
    expect(() => snapshot(dir, join(dir, "fourth"))).toThrow("Unsupported");
  });
});

it("accepts only canonical unprivileged development ports", () => {
  expect(devPort("1337")).toBe(1337);
  expect(devPort("65535")).toBe(65535);
  for (const value of ["1023", "65536", "01337", "2e3", "1337/path", ""])
    expect(() => devPort(value)).toThrow("ORUMAI_APPLE_DEV_PORT");
});
