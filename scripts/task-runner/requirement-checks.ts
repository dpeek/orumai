import { isAbsolute } from "node:path";
import { Schema } from "effect";
import {
  requirementCheckIds,
  requirementChecks,
  type RequirementCheckId,
} from "../../apps/web/src/requirement-checks.ts";

export const requirementCheckPattern = `^(?:${requirementCheckIds
  .map((id) => RegExp.escape(requirementChecks[id].title))
  .join("|")})$`;

type ScenarioSpan = {
  id: RequirementCheckId;
  firstLine: number;
  lastLine: number;
};
export type CheckedScenario = ScenarioSpan & { result: "passed" | "failed" };

// Accept only the exact top-level layout used by the fixed Worker tests.
// A missing closing line must never extend a citation into another test.
export function requirementCheckSpans(source: string): readonly ScenarioSpan[] {
  const lines = source.split(/\r?\n/u);
  const spans: ScenarioSpan[] = [];
  for (const id of requirementCheckIds) {
    const header = `it("${requirementChecks[id].title}", async () => {`;
    const start = lines.indexOf(header);
    if (start === -1 || start !== lines.lastIndexOf(header)) continue;
    let end = start + 1;
    while (end < lines.length && !/^\S/u.test(lines[end]!)) end++;
    if (lines[end] !== "});" || end === start + 1) continue;
    spans.push({ id, firstLine: start + 1, lastLine: end + 1 });
  }
  return spans;
}

const Assertion = Schema.Struct({
  ancestorTitles: Schema.Array(Schema.String),
  fullName: Schema.String,
  title: Schema.String,
  status: Schema.Literals(["passed", "failed", "skipped", "todo"]),
  failureMessages: Schema.Array(Schema.String),
  location: Schema.Struct({ line: Schema.Int, column: Schema.Int }),
});
const Report = Schema.Struct({
  success: Schema.Boolean,
  numPassedTests: Schema.Int,
  numFailedTests: Schema.Int,
  numTotalTests: Schema.Int,
  testResults: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      status: Schema.Literals(["passed", "failed"]),
      assertionResults: Schema.Array(Assertion),
    }),
  ),
});

// Vitest includes unselected tests as skipped in its JSON. A successful
// process alone gives no evidence that the requested checks actually ran.
export function readRequirementChecks(
  report: unknown,
  exitCode: number,
  absolutePath: string,
  source: string,
): readonly CheckedScenario[] {
  if (!Schema.is(Report)(report) || report.testResults.length !== 1) return [];
  const [file] = report.testResults;
  if (!file || !isAbsolute(absolutePath) || file.name !== absolutePath)
    return [];
  const rows = file.assertionResults;
  const spans = requirementCheckSpans(source);
  if (
    spans.length !== requirementCheckIds.length ||
    rows.length !== report.numTotalTests
  )
    return [];
  const checked: CheckedScenario[] = [];
  const assertionFailures: CheckedScenario[] = [];
  for (const span of spans) {
    const check = requirementChecks[span.id];
    const matches = rows.filter((row) => row.fullName === check.title);
    const [row] = matches;
    if (
      !absolutePath.endsWith("/" + check.file) ||
      !row ||
      matches.length !== 1 ||
      row.title !== check.title ||
      row.ancestorTitles.length ||
      row.location.line !== span.firstLine ||
      row.location.column !== 1 ||
      (row.status !== "passed" && row.status !== "failed") ||
      (row.status === "passed") !== (row.failureMessages.length === 0)
    )
      return [];
    const scenario = { ...span, result: row.status };
    checked.push(scenario);
    if (
      row.status === "failed" &&
      row.failureMessages.every((message) =>
        message.startsWith("AssertionError:"),
      )
    )
      assertionFailures.push(scenario);
  }
  const failures = checked.filter((c) => c.result === "failed");
  if (
    rows.filter((r) => r.status === "passed" || r.status === "failed")
      .length !== checked.length ||
    report.numFailedTests !== failures.length ||
    report.numPassedTests !== checked.length - failures.length
  )
    return [];
  if (
    exitCode === 0 &&
    report.success &&
    file.status === "passed" &&
    !failures.length
  )
    return checked;
  // Only attribute an actual assertion failure. A timeout or setup failure
  // cannot establish either a passing result or a behavioral regression.
  if (exitCode === 1 && !report.success && file.status === "failed")
    return assertionFailures;
  return [];
}
