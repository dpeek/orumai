import type { D1Database } from "@cloudflare/workers-types";
import type { Database, SQLQueryBindings } from "bun:sqlite";

export const testD1Database = (sqlite: Database): D1Database => {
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
    prepare: (sql: string) => ({
      ...bind(sql, []),
      bind: (...params: SQLQueryBindings[]) => bind(sql, params),
    }),
    batch: async (statements: ReturnType<typeof bind>[]) =>
      sqlite.transaction(() =>
        statements.map((statement) => statement.execute()),
      )(),
  } as unknown as D1Database;
};
