import {
  splitSqliteStatements,
  splitSqlStatements,
} from "@alchemy.run/sql/SqlFile";
import { Schema } from "effect";
import { lstat, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { GitSha } from "./task-runner/git.ts";

const Approval = Schema.Struct({ from: GitSha, to: GitSha });
type Approval = typeof Approval.Type;
const receipt = (source: string) =>
  join(source, ".alchemy", "approved-cutover.json");

export class CutoverApprovalRequired extends Error {}

export async function approveCutover(source: string, approval: Approval) {
  if (!Schema.is(Approval)(approval) || approval.from === approval.to)
    throw new Error("Expected two distinct full Git commit SHAs.");
  await mkdir(join(source, ".alchemy"), { recursive: true, mode: 0o700 });
  await writeFile(receipt(source), JSON.stringify(approval) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
}

// Use the SQLite statement splitter shipped with our migration provider.
// A drop followed by a table rebuild can lose rows or columns too. Exempt
// only temporary tables explicitly created in the same migration.
export function dropsStorage(sql: string) {
  const temporary = new Set<string>();
  for (const statement of splitSqlStatements(sql).flatMap(
    splitSqliteStatements,
  )) {
    const tokens =
      statement
        .match(
          /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|[\w$]+|\S/g,
        )
        ?.filter((s) => !s.startsWith("--") && !s.startsWith("/*"))
        .map((s) => s.toUpperCase()) ?? [];
    const [action, kind, name, operation] = tokens;
    if (
      action === "CREATE" &&
      (kind === "TEMP" || kind === "TEMPORARY") &&
      name === "TABLE" &&
      operation &&
      operation !== "IF" &&
      tokens[4] !== "."
    )
      temporary.add(operation);
    if (kind !== "TABLE") continue;
    if (
      action === "DROP" &&
      !(name && tokens.length === 3 && temporary.delete(name))
    )
      return true;
    if (action === "ALTER") {
      // SQLite permits DROP with or without COLUMN. Quoted identifiers
      // and literal defaults keep their delimiters in the token list.
      if (tokens.includes("DROP")) return true;
      // A temporary table may no longer shadow an existing name.
      if (tokens.includes("RENAME")) temporary.clear();
    }
  }
  return false;
}

// Compare the stack's literal binding declarations without executing it.
// Bun normalizes quoting, comments, generic type arguments and formatting.
function bindings(source: string) {
  const code = new Bun.Transpiler({ loader: "ts" }).transformSync(source);
  const declarations =
    code.match(/\b\w+:\s*Cloudflare\.DurableObject\([^()]*\)/g) ?? [];
  if (
    declarations.length !==
    (code.match(/Cloudflare\.DurableObject\(/g) ?? []).length
  )
    return null;
  return new Set(declarations);
}

type Git = (...args: string[]) => Promise<string>;

async function cutoverReason(git: Git, { from, to }: Approval) {
  // Inspect the entire unpublished range. A harmless follow-up commit can
  // still activate an earlier, held migration. Treat moves out of staging
  // like additions, even when the file's content is unchanged.
  const paths = await git(
    "diff",
    "--no-renames",
    "--name-only",
    "-z",
    from,
    to,
    "--",
    "apps/web/drizzle",
    "alchemy.run.ts",
  );
  for (const path of paths.split("\0")) {
    if (path === "alchemy.run.ts") {
      const old = bindings(await git("show", from + ":" + path));
      const next = bindings(await git("show", to + ":" + path));
      if (
        !old ||
        !next ||
        Array.from(old).some((binding) => !next.has(binding))
      )
        return "Durable Object bindings changed";
    } else if (
      path.endsWith(".sql") &&
      dropsStorage(await git("show", to + ":" + path))
    ) {
      return "D1 storage removal in " + path;
    }
  }
  return null;
}

export async function authorizeCutover(
  git: Git,
  source: string,
  verified: boolean,
  target: Approval,
) {
  const reason = await cutoverReason(git, target);
  if (!reason) return false;
  const { from, to } = target;
  const hold = new CutoverApprovalRequired(
    `${reason}. Separate owner approval and a manual production release are required for ${from} → ${to}.`,
  );
  // Only --deploy-main verifies inside the release checkout. An automatic
  // task or recovery must never spend even a matching manual approval.
  if (!verified) throw hold;
  const path = receipt(source);
  const stat = await lstat(path).catch(() => null);
  if (!stat?.isFile() || (stat.mode & 0o077) !== 0) throw hold;
  const approved = Schema.decodeUnknownOption(Schema.fromJsonString(Approval), {
    onExcessProperty: "error",
  })(await readFile(path, "utf8"));
  if (
    approved._tag === "None" ||
    approved.value.from !== from ||
    approved.value.to !== to
  )
    throw hold;
  // Concurrent attempts cannot both consume the receipt.
  await unlink(path);
  return true;
}
