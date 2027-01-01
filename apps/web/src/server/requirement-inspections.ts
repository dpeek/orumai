import { Schema } from "effect";
import {
  citesCheckedCase,
  inspectionLimit,
  RequirementInspection,
  validInspectionSources,
  type AutomaticPlanningClaim,
  type AutomaticPlanningRequest,
  type InspectionTarget,
} from "../decisions-contract.ts";
import type { AutomaticEvidence } from "./automatic-planning-context.ts";

// Both callers supply a private, project-scoped goals CTE. Match the original
// line and its uninterrupted version, including goals saved before versioning.
// Unanswered targets in the turn's array have no status and are never proof.
export const requirementInspections = (goals: "goals" | "project_goals") => `
  criteria AS MATERIALIZED (
    SELECT g.id, g.project_id, line.key, line.value,
      coalesce((SELECT json_extract(v.value,'$.version')
        FROM json_each(g.fields,'$.requirementVersions') v
        WHERE json_extract(v.value,'$.text') = line.value), g.id) AS version
    FROM ${goals} g, json_each(g.fields,'$.requirements') line
  ),
  inspected AS MATERIALIZED (
    SELECT c.id, c.key, t.commit_sha, t.started_at, result.value AS finding,
      row_number() OVER (PARTITION BY c.id, c.key ORDER BY t.started_at DESC, t.rowid DESC) AS rank
    FROM criteria c JOIN task_projects p ON p.id = c.project_id
    JOIN automatic_planning_turns t ON t.project_id = p.id AND t.outcome = 'completed'
      AND t.repository_url = p.repository_url AND t.base_branch = p.base_branch
    JOIN json_each(t.inspections) result ON json_extract(result.value, '$.goalId') = c.id
      AND json_extract(result.value,'$.text') = c.value
      AND json_extract(result.value,'$.version') = c.version
    WHERE json_extract(result.value,'$.status') IS NOT NULL
  )`;

// "Current" only means the latest published revision seen by a completed
// planning pass for this repository. The runner rechecks its own fetched SHA.
export const readInspections = `, ${requirementInspections("goals")}
  SELECT r.id, r.commit_sha AS sha, r.started_at AS at, r.finding,
    r.commit_sha = (SELECT t.commit_sha FROM automatic_planning_turns t
      WHERE t.project_id = p.id AND t.outcome = 'completed'
        AND t.repository_url = p.repositoryUrl AND t.base_branch = p.baseBranch
      ORDER BY t.started_at DESC, t.rowid DESC LIMIT 1) AS current
  FROM inspected r JOIN goals g ON g.id = r.id JOIN projects p ON p.id = g.project_id
  WHERE r.rank = 1 ORDER BY r.id, r.key`;

export type InspectionRow = {
  id: string;
  sha: string;
  at: number;
  current: number;
  finding: string;
};
const decode = Schema.decodeUnknownSync(RequirementInspection);
export function inspectionsByGoal(rows: readonly InspectionRow[]) {
  const map = new Map<string, RequirementInspection[]>();
  for (const { id, sha, at, current, finding } of rows) {
    const list = map.get(id) ?? [];
    list.push(
      decode({ ...JSON.parse(finding), commit: sha, at, current: !!current }),
    );
    map.set(id, list);
  }
  return map;
}

export type Candidate = InspectionTarget & {
  lastCommit: string | null;
  lastStatus: RequirementInspection["status"] | null;
};

export function inspectionTargets(
  evidence: AutomaticEvidence,
  subjects: AutomaticPlanningClaim["subjects"],
  commit: string,
) {
  const eligible = new Set(
    subjects
      .filter((s) => s.review?.kind === "evidence" && s.taskId === null)
      .map((s) => s.goalId),
  );
  return (evidence.candidates ?? [])
    .filter((c) => eligible.has(c.goalId) && c.lastCommit !== commit)
    .slice(0, inspectionLimit)
    .map(({ goalId, text, version }) => ({ goalId, text, version }));
}

// Preserve the exact order reserved for this lease. Codex supplies only
// indices. The Worker owns the requirement identity and the published SHA.
export function recordInspections(
  reserved: string | null,
  input: Extract<AutomaticPlanningRequest, { action: "finish" }>,
  evidence: AutomaticEvidence,
): string | null | false {
  const targets: InspectionTarget[] = reserved ? JSON.parse(reserved) : [];
  const reports = input.inspections ?? [];
  const byTarget = new Map(reports.map((r) => [r.target, r]));
  // One fixture run per turn. Multiple requirements may cite the same
  // scenario, but they must agree on its bounds and outcome.
  const checks = reports.flatMap(({ check }) => (check ? [check] : []));
  for (const check of checks) {
    if (
      checks.some((other) =>
        other.id === check.id
          ? other.firstLine !== check.firstLine ||
            other.lastLine !== check.lastLine ||
            other.result !== check.result
          : other.firstLine <= check.lastLine &&
            other.lastLine >= check.firstLine,
      )
    )
      return false;
  }
  if (
    reports.length !== byTarget.size ||
    reports.some(
      (r) =>
        !targets[r.target] ||
        !validInspectionSources(r) ||
        (r.check && !citesCheckedCase(r.test, r.check)),
    )
  )
    return false;
  if (!targets.length) return null;
  const saved = targets.map(({ goalId, text, version }, index) => {
    const target = { goalId, text, version };
    const report = byTarget.get(index);
    if (!report) return target;
    const { code, test, status, summary, check } = report;
    return {
      ...target,
      status,
      summary,
      code,
      test,
      ...(check ? { check } : {}),
    };
  });
  // Don't open an owner question solely about a gap this review resolved.
  // Release uncertainty and outstanding failures still need attention.
  const question = input.proposal;
  if (question && question.taskId === null) {
    const { goalId } = question;
    const delivery = evidence.deliveries?.find((d) => d.goalId === goalId);
    if (
      delivery?.missing.length &&
      !delivery.risk &&
      !delivery.failedCheck &&
      delivery.outcome !== "release-unconfirmed"
    ) {
      const supported = new Set<string>();
      for (const c of evidence.candidates ?? []) {
        if (
          c.goalId === goalId &&
          c.lastCommit === input.commit &&
          c.lastStatus === "supported"
        )
          supported.add(c.text);
      }
      for (const r of saved) {
        if (
          r.goalId === goalId &&
          "status" in r &&
          r.status === "supported" &&
          (!r.check || r.check.result === "passed")
        )
          supported.add(r.text);
      }
      if (delivery.missing.every((text) => supported.has(text))) return false;
    }
  }
  return JSON.stringify(saved);
}
