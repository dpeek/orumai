import { Database } from "bun:sqlite";

// Name the counts the CLI may print. For a healthy projection all gap
// counts must be zero. Totals such as live leases are informational.
export const countAudit = <Field extends string>(
  sql: string,
  totals: readonly Field[],
  gaps: readonly Field[],
) => {
  const read = (db: Database) =>
    db.query<Record<Field, number>, []>(sql).get()!;

  const run = () => {
    const args = Bun.argv.slice(2);
    if (args.length !== 1)
      throw new Error("Pass a migrated SQLite snapshot path or --sql.");
    const file = args[0]!;
    if (file === "--sql") console.log(sql);
    else {
      using db = new Database(file, { readonly: true });
      const report = read(db);
      console.log(JSON.stringify(report, null, 2));
      if (gaps.some((key) => report[key])) process.exitCode = 1;
    }
  };

  return { sql, fields: [...totals, ...gaps], gaps, read, run };
};
