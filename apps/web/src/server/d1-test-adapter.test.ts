import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { testD1Database } from "./d1-test-adapter.ts";
import { d1DepthCheck } from "./d1-test-depth.ts";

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

const sum = (terms: number) => Array(terms).fill("1").join(" + ");

it("compiles reads and writes through depth 100 without executing them", () => {
  using sqlite = new Database(":memory:");
  sqlite.exec("CREATE TABLE items (id INTEGER PRIMARY KEY)");
  const check = d1DepthCheck();
  const capture = check.capture(sqlite);
  capture(`SELECT ${sum(100)}`);
  capture("INSERT INTO items VALUES (?)");
  capture("INSERT INTO items VALUES (?)");
  check.verify();
  expect(sqlite.query("SELECT * FROM items").all()).toEqual([]);
});

it("reports an oversized write even after an intentionally broken fixture query", () => {
  using sqlite = new Database(":memory:");
  sqlite.exec("CREATE TABLE items (id INTEGER PRIMARY KEY)");
  const check = d1DepthCheck();
  const capture = check.capture(sqlite);
  capture("SELECT * FROM missing_table");
  capture(`UPDATE items SET id = ${sum(101)}`);
  expect(check.verify).toThrow(/maximum depth 100[\s\S]+UPDATE items/);
});

it("rechecks identical SQL when the fixture gains a trigger", () => {
  using sqlite = new Database(":memory:");
  sqlite.exec("CREATE TABLE items (id INTEGER PRIMARY KEY)");
  const check = d1DepthCheck();
  const capture = check.capture(sqlite);
  const sql = "INSERT INTO items VALUES (?)";
  capture(sql);
  sqlite.exec(`CREATE TRIGGER depth AFTER INSERT ON items
    BEGIN SELECT ${sum(101)}; END`);
  capture(sql);
  expect(check.verify).toThrow(/maximum depth 100[\s\S]+INSERT INTO items/);
});

it("optionally reports the first query above 90 without failing the suite", () => {
  using sqlite = new Database(":memory:");
  const warnings: Error[] = [];
  const check = d1DepthCheck((site) => warnings.push(site));
  const capture = check.capture(sqlite);
  capture(`SELECT ${sum(90)}`);
  capture(`SELECT ${sum(91)}`);
  capture(`SELECT ${sum(100)}`);
  check.verify();
  expect(warnings).toHaveLength(1);
  expect(warnings[0]?.message).toMatch(/maximum depth 90/);
  expect(warnings[0]?.stack).toContain("d1-test-adapter.test.ts");
});
