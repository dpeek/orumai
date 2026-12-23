import { detailProperties, detailSection, timestamp } from "@orumai/ui";
import type { Html } from "effect/ui/html";
import type { Decision, Goal } from "./decisions-contract.ts";
import type { DeliveryAttempt } from "./task-run-contract.ts";

const outcomes = {
  failed: "Failed",
  "branch-review": "Branch awaiting review",
  deployed: "Verified deployment",
  "release-unconfirmed": "Release unconfirmed",
  interrupted: "Interrupted",
} satisfies Record<NonNullable<DeliveryAttempt["outcome"]>, string>;

export const reviewedRequirements = <Message>(
  { implementation, approvedTaskId }: Decision,
  goal: Goal,
  h: Html.H<Message>,
) => {
  const reviewed = implementation?.reviewedRequirements;
  const scoped = implementation?.requirementIndices !== undefined;
  return detailSection(
    {
      title: scoped
        ? "Requirements in scope"
        : approvedTaskId
          ? "Reviewed requirements"
          : "Goal requirements at proposal",
      content:
        reviewed === undefined
          ? h.p.children("Requirement wording and versions were not recorded.")
          : reviewed.length === 0
            ? h.p.children(
                scoped
                  ? "This task targets no specific goal requirements."
                  : "The goal had no requirements at proposal.",
              )
            : [
                !scoped &&
                  h.p
                    .class("decision-muted")
                    .children(
                      "This older proposal recorded the whole goal for context. Its delivery cannot be attributed to individual requirements.",
                    ),
                h.ol.children(
                  reviewed.map(({ text, version }) => {
                    const current =
                      goal.requirementVersions?.some(
                        (line) =>
                          line.text === text && line.version === version,
                      ) ??
                      (goal.requirements.includes(text) && goal.id === version);
                    return h.li
                      .key(text)
                      .children(
                        h.p.class("decision-task-text").children(text),
                        h.small
                          .class("decision-muted")
                          .children(
                            current ? "Current version" : "Earlier version",
                            " · ",
                            h.code.children(version),
                          ),
                      );
                  }),
                ),
              ],
    },
    h,
  );
};

export const deliveryHistory = <Message>(
  attempts: readonly DeliveryAttempt[] | undefined,
  now: number,
  h: Html.H<Message>,
) =>
  detailSection(
    {
      title: "Delivery attempts",
      content: attempts?.length
        ? h.ol.class("decision-activity").children(
            attempts.map((attempt) => {
              const { candidateCommit, resultCommit, checks, unresolvedRisks } =
                attempt;
              const links = [
                ["Review branch", attempt.branchUrl],
                ["Live deployment", attempt.liveUrl],
                ["Deployment details", attempt.deploymentDetailsUrl],
                ["Preview", attempt.previewUrl],
              ] as const;
              const status = attempt.outcome
                ? outcomes[attempt.outcome]
                : attempt.releaseUnconfirmed
                  ? "Release unconfirmed"
                  : "Awaiting outcome";
              return h.li.key(`${attempt.runId}:${attempt.attempt}`).children(
                h.div
                  .class("decision-meta")
                  .children(
                    h.strong.children(
                      attempt.attempt === "recovery"
                        ? "Recovery"
                        : "Implementation",
                      " · ",
                      status,
                    ),
                    timestamp(attempt.finishedAt ?? attempt.startedAt, now, h),
                  ),
                h.p
                  .class("decision-task-text")
                  .children(attempt.summary ?? "Change summary unavailable."),
                attempt.reason && h.p.children(attempt.reason),
                detailProperties(
                  [
                    {
                      label: "Candidate commit",
                      value: candidateCommit
                        ? h.code.children(candidateCommit)
                        : "Unavailable",
                    },
                    {
                      label: "Result commit",
                      value: resultCommit
                        ? h.code.children(resultCommit)
                        : "Unavailable",
                    },
                  ],
                  h,
                ),
                h.strong.children("Checks"),
                checks?.length
                  ? h.ul.children(
                      checks.map((check) =>
                        h.li.children(
                          check.name,
                          " · ",
                          check.result === "passed" ? "Passed" : "Failed",
                          check.candidateCommit &&
                            check.candidateCommit !== candidateCommit && [
                              " · ",
                              h.code.children(check.candidateCommit),
                            ],
                        ),
                      ),
                    )
                  : h.p.children("Check results unavailable."),
                h.strong.children("Unresolved risks"),
                unresolvedRisks?.length
                  ? h.ul.children(
                      unresolvedRisks.map((risk) => h.li.children(risk)),
                    )
                  : h.p.children(
                      unresolvedRisks
                        ? "No unresolved risks reported."
                        : "Risk assessment unavailable.",
                    ),
                h.div
                  .class("decision-actions")
                  .children(
                    links.map(
                      ([label, href]) =>
                        href &&
                        h.a
                          .attrs({ href, target: "_blank", rel: "noreferrer" })
                          .children(label),
                    ),
                  ),
              );
            }),
          )
        : h.p.children(
            "No delivery evidence was archived for this approval. Change summaries, commits, check results, risks and delivery links are unavailable here.",
          ),
    },
    h,
  );
