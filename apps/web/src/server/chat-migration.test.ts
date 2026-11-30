import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { ChatChannelId } from "../chat-contract.ts";
import { Schema } from "effect";

it("preserves channel IDs, history, and accepted membership when separating Chat from Teams", async () => {
  using db = new Database(":memory:");
  const root = new URL("../../drizzle/", import.meta.url).pathname;
  const migrations = Array.from(
    new Bun.Glob("*/migration.sql").scanSync(root),
  ).sort();
  let originalChannels: { team_id: string; id: string }[] = [];
  for (const entry of migrations) {
    if (entry.endsWith("_chat/migration.sql")) {
      db.exec(`
        PRAGMA foreign_keys = ON;
        INSERT INTO accounts (id, active, security_revision) VALUES
          ('owner', 1, 'v1'), ('member', 1, 'v1'), ('pending', 1, 'v1');
        INSERT INTO teams (id, name, owner_id) VALUES ('t1', 'First', 'owner'), ('t2', 'Second', 'owner');
      `);
    }
    if (entry.endsWith("_independent_chat_channels/migration.sql")) {
      originalChannels = db
        .query<{ team_id: string; id: string }, []>(
          "SELECT team_id, id FROM chat_channels ORDER BY team_id",
        )
        .all();
      db.exec(`
        INSERT INTO team_memberships (team_id, account_id, invitation_id, accepted_at)
        VALUES ('t1', 'member', 'accept', 1), ('t1', 'pending', 'pending', NULL);
        INSERT INTO chat_messages (channel_id, sequence, author_id, request_id, body, sent_at)
        SELECT id, 1, 'member', 'request', 'Earlier message', 10 FROM chat_channels WHERE team_id = 't1';
      `);
    }
    db.exec(await Bun.file(root + entry).text());
  }

  const rows = db
    .query<{ owner_id: string; name: string; id: string }, []>(
      "SELECT owner_id, name, id FROM chat_channels ORDER BY name",
    )
    .all();
  expect(rows).toEqual([
    { id: originalChannels[0]!.id, owner_id: "owner", name: "First" },
    { id: originalChannels[1]!.id, owner_id: "owner", name: "Second" },
  ]);
  expect(new Set(rows.map(({ id }) => id)).size).toBe(2);
  expect(rows.every(({ id }) => Schema.is(ChatChannelId)(id))).toBe(true);
  db.run("DELETE FROM teams WHERE id = 't1'");
  expect(
    db
      .query(
        "SELECT account_id FROM chat_channel_members WHERE channel_id = ? ORDER BY account_id",
      )
      .all(rows[0]!.id),
  ).toEqual([{ account_id: "member" }, { account_id: "owner" }]);
  expect(db.query("SELECT * FROM chat_messages").all()).toEqual([
    {
      conversation_id: rows[0]!.id,
      sequence: 1,
      author_id: "member",
      request_id: "request",
      body: "Earlier message",
      sent_at: 10,
    },
  ]);
  expect(
    db.query("SELECT id, channel_id FROM chat_conversations ORDER BY id").all(),
  ).toEqual(
    originalChannels
      .map(({ id }) => ({ id, channel_id: id }))
      .sort((left, right) => left.id.localeCompare(right.id)),
  );
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
});
