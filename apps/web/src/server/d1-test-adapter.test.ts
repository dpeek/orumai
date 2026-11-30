import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { testD1Database } from "./d1-test-adapter.ts";

it("rolls back earlier writes when a D1 batch fails", async () => {
  using sqlite = new Database(":memory:");
  sqlite.exec("CREATE TABLE items (id INTEGER PRIMARY KEY)");
  const db = testD1Database(sqlite);
  const insert = () => db.prepare("INSERT INTO items (id) VALUES (?)").bind(1);

  await expect(db.batch([insert(), insert()])).rejects.toThrow(
    "UNIQUE constraint failed: items.id",
  );
  expect(sqlite.query("SELECT id FROM items").all()).toEqual([]);
});
