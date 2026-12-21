import type { D1Database } from "@cloudflare/workers-types";
import { afterAll } from "@effect/vitest";
import type { Database, SQLQueryBindings } from "bun:sqlite";
import { d1DepthCheck } from "./d1-test-depth.ts";

// Vitest hides console messages from passing tests by default.
const reportDepth = (site: Error) => {
  const caller = site.stack
    ?.split("\n")
    .find((line) => /^\s+at /.test(line) && !line.includes("/d1-test-"));
  process.stderr.write(
    `D1 expression depth above 90 (limit 100) ${caller?.trim() ?? site.message}\n`,
  );
};

// Check after the suite so application error handling cannot hide a failure.
const depth = process.env.VITEST
  ? d1DepthCheck(
      process.env.ORUMAI_D1_DEPTH_REPORT === "1" ? reportDepth : undefined,
    )
  : undefined;
if (depth) afterAll(depth.verify);

export const testD1Database = (sqlite: Database): D1Database => {
  const capture = depth?.capture(sqlite);
  const totalChanges = sqlite.query<{ changes: number }, []>(
    "SELECT total_changes() AS changes",
  );
  const bind = (sql: string, params: SQLQueryBindings[]) => {
    const execute = () => {
      const before = totalChanges.get()!.changes;
      const results = sqlite.query(sql).all(...params);
      return {
        results,
        meta: { changes: totalChanges.get()!.changes - before },
      };
    };
    return {
      execute,
      all: async () => execute(),
      run: async () => execute(),
      first: async (column?: string) => {
        const row = sqlite
          .query<Record<string, unknown>, SQLQueryBindings[]>(sql)
          .get(...params);
        return column === undefined ? row : (row?.[column] ?? null);
      },
      raw: async () => sqlite.query(sql).values(...params),
    };
  };
  return {
    prepare: (sql: string) => {
      capture?.(sql);
      return {
        ...bind(sql, []),
        bind: (...params: SQLQueryBindings[]) => bind(sql, params),
      };
    },
    batch: async (statements: ReturnType<typeof bind>[]) =>
      sqlite.transaction(() =>
        statements.map((statement) => statement.execute()),
      )(),
  } as unknown as D1Database;
};
