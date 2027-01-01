import { expect, it } from "@effect/vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  approveCutover,
  authorizeCutover,
  CutoverApprovalRequired,
  dropsStorage,
} from "./production-cutover.ts";

it("recognizes D1 drops across statements, comments, quoted names and Drizzle breakpoints", () => {
  for (const sql of [
    "DROP TABLE IF EXISTS `old_rows`;",
    "ALTER /* previous */ TABLE [old] DROP [second];",
    'ALTER TABLE main."old table" DROP -- obsolete\nCOLUMN "old number";',
    "ALTER TABLE café DROP COLUMN score;",
    "CREATE TEMP TABLE t (id); ALTER TABLE t RENAME TO tmp; DROP TABLE t;",
    "CREATE INDEX x ON t(id);--> statement-breakpoint DROP TABLE t;",
    "CREATE TABLE __new_x (id); DROP TABLE x; ALTER TABLE __new_x RENAME TO x;",
  ])
    expect(dropsStorage(sql)).toBe(true);
  for (const sql of [
    "CREATE TABLE logs (msg TEXT DEFAULT 'DROP TABLE old');",
    "CREATE TEMP TABLE local (id); DROP TABLE local;",
    "-- DROP TABLE x\nALTER TABLE t ADD COLUMN dropped TEXT DEFAULT 'drop';",
    "DROP TRIGGER old_trigger; DROP INDEX old_idx;",
  ])
    expect(dropsStorage(sql)).toBe(false);
});

it("consumes a private approval only for the exact manual release and only once", async () => {
  const source = await mkdtemp(join(tmpdir(), "orumai-cutover-"));
  const approval = { from: "a".repeat(40), to: "b".repeat(40) };
  const file = join(source, ".alchemy/approved-cutover.json");
  const git = async (command: string) =>
    command === "diff"
      ? "apps/web/drizzle/20270101000000_test/migration.sql\0"
      : "DROP TABLE stale;";
  const check = (target = approval, verified = true) =>
    authorizeCutover(git, source, verified, target);
  try {
    await expect(check()).rejects.toThrow(CutoverApprovalRequired);
    await expect(
      approveCutover(source, { ...approval, from: "HEAD^" }),
    ).rejects.toThrow();
    await approveCutover(source, approval);
    await expect(approveCutover(source, approval)).rejects.toThrow();
    await expect(check(approval, false)).rejects.toThrow(
      CutoverApprovalRequired,
    );
    for (const key of ["from", "to"])
      await expect(
        check({ ...approval, [key]: "c".repeat(40) }),
      ).rejects.toThrow(CutoverApprovalRequired);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(approval);
    await expect(check()).resolves.toBe(true);
    await expect(check()).rejects.toThrow(CutoverApprovalRequired);
    await writeFile(file, "garbage", { mode: 0o600 });
    await expect(check()).rejects.toThrow(CutoverApprovalRequired);
  } finally {
    await rm(source, { recursive: true, force: true });
  }
});

it("holds class and binding changes including commented-out declarations", async () => {
  const target = { from: "a".repeat(40), to: "b".repeat(40) };
  const old =
    'TASKS_REPLICA: Cloudflare.DurableObject<T>("TasksReplica", {storage: "sqlite"}),';
  for (const changed of [
    old.replace("TasksReplica", "Replacement"),
    old.replace("TASKS_REPLICA", "REPLACEMENT"),
    old.replace("storage:", 'className: "Replacement", storage:'),
    "/* " + old + " */",
  ]) {
    const git = async (command: string, path: string) =>
      command === "diff"
        ? "alchemy.run.ts\0"
        : "const bindings = {" +
          (path.startsWith(target.from) ? old : changed) +
          "};";
    await expect(authorizeCutover(git, "", false, target)).rejects.toThrow(
      CutoverApprovalRequired,
    );
  }
});
