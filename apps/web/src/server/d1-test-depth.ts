import type { Database } from "bun:sqlite";

// The CLI can lower SQLITE_LIMIT_EXPR_DEPTH for a connection. Bun's SQLite
// API cannot. Compile SQL on the fixture's schema, without copying data or
// running mutations. The marker before each plan identifies a failed prepare.
const check = (
  schema: string,
  statements: Map<string, Error>,
  limit: number,
) => {
  const queries = [...statements.keys()];
  const plans = queries.map(
    (sql, index) => `.print ${index}\nEXPLAIN QUERY PLAN ${sql}\n;`,
  );
  let start = 0;
  while (start < plans.length) {
    const input = `${schema}
PRAGMA foreign_keys = ON;
PRAGMA query_only = ON;
.explain off
.mode off
.limit expr_depth ${limit}
${plans.slice(start).join("\n")}
`;
    const result = Bun.spawnSync(
      ["sqlite3", "-batch", "-bail", "-init", "/dev/null", ":memory:"],
      { stdin: new TextEncoder().encode(input) },
    );
    if (result.exitCode === 0) return;
    const reason = result.stderr.toString().trim();
    const index = Number.parseInt(
      result.stdout.toString().trim().split("\n").at(-1)!,
      10,
    );
    const sql = queries[index];
    if (!sql || index < start)
      throw new Error(`D1 schema check failed: ${reason}`);
    // Rollback and missing-projection tests intentionally query absent tables.
    // Keep checking later statements in the batch.
    if (reason.includes("no such table:")) {
      start = index + 1;
      continue;
    }
    const site = statements.get(sql)!;
    site.message = `D1 prepare failed at expression depth ${limit}: ${reason}\n${sql.trim().slice(0, 100)}`;
    return site;
  }
};

export const d1DepthCheck = (warn?: (site: Error) => void) => {
  // Vitest isolates files. Share a single batch across tests that use the
  // same schema, including fixtures stopped at an earlier migration.
  const schemas = new Map<string, Map<string, Error>>();
  return {
    capture(sqlite: Database) {
      const version = sqlite.query<{ schema_version: number }, []>(
        "PRAGMA schema_version",
      );
      let revision: number | undefined;
      let statements: Map<string, Error>;
      return (sql: string) => {
        const current = version.get()!.schema_version;
        if (current !== revision) {
          const { schema } = sqlite
            .query<{ schema: string }, []>(
              `SELECT coalesce(group_concat(sql || char(10) || ';', char(10)), '') AS schema
               FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*'`,
            )
            .get()!;
          statements = schemas.get(schema) ?? new Map();
          schemas.set(schema, statements);
          revision = current;
        }
        if (!statements.has(sql)) statements.set(sql, new Error());
      };
    },
    verify() {
      let advisory: Error | undefined;
      for (const [schema, statements] of schemas) {
        const failure = check(schema, statements, 100);
        if (failure) throw failure;
        if (warn) advisory ??= check(schema, statements, 90);
      }
      if (advisory) warn?.(advisory);
    },
  };
};
