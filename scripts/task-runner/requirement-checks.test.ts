import { expect, it } from "@effect/vitest";
import {
  requirementCheckIds,
  requirementChecks,
} from "../../apps/web/src/requirement-checks.ts";
import {
  readRequirementChecks,
  requirementCheckPattern,
  requirementCheckSpans,
} from "./requirement-checks.ts";

const file = requirementChecks["planning-race"].file;
const path = "/fixture/" + file;
const titles = requirementCheckIds.map((id) => requirementChecks[id].title);
const test = (title: string) => `it("${title}", async () => {
  expect(true).toBe(true);
});`;
const source = titles.map(test).join("\n");
const rows = titles.map((title, index) => ({
  ancestorTitles: [],
  fullName: title,
  title,
  status: "passed",
  failureMessages: [],
  location: { line: index * 3 + 1, column: 1 },
}));
const report = {
  success: true,
  numPassedTests: 4,
  numFailedTests: 0,
  numTotalTests: 5,
  testResults: [
    {
      name: path,
      status: "passed",
      assertionResults: [
        ...rows,
        {
          ...rows[0]!,
          fullName: "Other",
          title: "Other",
          status: "skipped",
          location: { line: 25, column: 1 },
        },
      ],
    },
  ],
};
const read = (value: unknown, exit = 0) =>
  readRequirementChecks(value, exit, path, source);

it("targets exactly the named top-level scenarios in the Worker fixture", async () => {
  const actual = await Bun.file(
    new URL("../../" + file, import.meta.url),
  ).text();
  const spans = requirementCheckSpans(actual);
  expect(spans.map((s) => s.id)).toEqual(requirementCheckIds);
  const pattern = new RegExp(requirementCheckPattern);
  for (const title of titles) {
    expect(pattern.test(title)).toBe(true);
    expect(pattern.test("other " + title)).toBe(false);
    expect(pattern.test(title + " extra")).toBe(false);
  }
  expect(read(report)).toEqual(
    requirementCheckIds.map((id, index) => ({
      id,
      firstLine: index * 3 + 1,
      lastLine: index * 3 + 3,
      result: "passed",
    })),
  );
});

it("does not extend a test span across another declaration or guess between duplicates", () => {
  const first = test(titles[0]!);
  for (const invalid of [
    source.replace("});", ""),
    source + "\n" + first,
    "  " + source,
    source.replace("});", "const other = 1;\n});"),
  ]) {
    expect(requirementCheckSpans(invalid).map((s) => s.id)).toEqual(
      requirementCheckIds.slice(1),
    );
    expect(readRequirementChecks(report, 0, path, invalid)).toEqual([]);
  }
});

it("rejects absent, skipped, duplicated, inconsistent or mislocated assertions", () => {
  const suite = report.testResults[0]!;
  const rest = suite.assertionResults.slice(1);
  const first = rows[0]!;
  for (const invalid of [
    null,
    { ...report, success: false },
    { ...report, numPassedTests: 3 },
    { ...report, testResults: [suite, suite] },
    { ...report, testResults: [{ ...suite, name: "/other/" + file }] },
    { ...report, testResults: [{ ...suite, status: "failed" }] },
    ...[
      rest,
      [first, first, ...rest],
      [{ ...first, status: "skipped" }, ...rest],
      [{ ...first, title: "Other" }, ...rest],
      [{ ...first, location: { line: 2, column: 1 } }, ...rest],
      [{ ...first, failureMessages: ["private"] }, ...rest],
    ].map((assertionResults) => ({
      ...report,
      numTotalTests: assertionResults.length,
      testResults: [{ ...suite, assertionResults }],
    })),
  ])
    expect(read(invalid)).toEqual([]);
  expect(read(report, 1)).toEqual([]);
});

it("reports only the failing check on a failed run and never returns error details", () => {
  const suite = report.testResults[0]!;
  const failed = {
    ...report,
    success: false,
    numPassedTests: 3,
    numFailedTests: 1,
    testResults: [
      {
        ...suite,
        status: "failed",
        assertionResults: [
          {
            ...rows[0]!,
            status: "failed",
            failureMessages: ["AssertionError: Private stack"],
          },
          ...suite.assertionResults.slice(1),
        ],
      },
    ],
  };
  expect(read(failed, 1)).toEqual([
    { id: "planning-race", result: "failed", firstLine: 1, lastLine: 3 },
  ]);
  expect(read(failed, 0)).toEqual([]);
  expect(read(failed, 137)).toEqual([]);
  for (const message of [
    "Error: Test timed out in 5000ms.",
    "Error: Fixture failed",
  ]) {
    failed.testResults[0]!.assertionResults[0]!.failureMessages = [message];
    expect(read(failed, 1)).toEqual([]);
  }
  // A separate case can still supply useful evidence on the same run.
  const second = failed.testResults[0]!.assertionResults[1]!;
  second.status = "failed";
  second.failureMessages = ["AssertionError: Private stack"];
  expect(read({ ...failed, numPassedTests: 2, numFailedTests: 2 }, 1)).toEqual([
    { id: "planning-decline", result: "failed", firstLine: 4, lastLine: 6 },
  ]);
});
