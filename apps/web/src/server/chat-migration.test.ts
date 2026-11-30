import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { ChatChannelId } from "../chat-contract.ts";
import { Schema } from "effect";

it("backfills exactly one stable #general for each existing team", async () => {
  using db = new Database(":memory:");
  const root = new URL("../../drizzle/", import.meta.url).pathname;
  const migrations = Array.from(
    new Bun.Glob("*/migration.sql").scanSync(root),
  ).sort();
  for (const entry of migrations) {
    if (entry.endsWith("_chat/migration.sql")) {
      db.exec(`
        PRAGMA foreign_keys = ON;
        INSERT INTO accounts (id, active, security_revision) VALUES ('owner', 1, 'v1');
        INSERT INTO teams (id, name, owner_id) VALUES ('t1', 'First', 'owner'), ('t2', 'Second', 'owner');
      `);
    }
    db.exec(await Bun.file(root + entry).text());
  }

  const rows = db
    .query<{ team_id: string; name: string; id: string }, []>(
      "SELECT team_id, name, id FROM chat_channels ORDER BY team_id",
    )
    .all();
  expect(rows).toMatchObject([
    { team_id: "t1", name: "general" },
    { team_id: "t2", name: "general" },
  ]);
  expect(new Set(rows.map(({ id }) => id)).size).toBe(2);
  expect(rows.every(({ id }) => Schema.is(ChatChannelId)(id))).toBe(true);
  expect(() =>
    db.run(
      "INSERT INTO chat_channels (id, team_id, name) VALUES (?, 't1', 'general')",
      [crypto.randomUUID().replaceAll("-", "")],
    ),
  ).toThrow();
});
