export const requirementCheckIds = [
  "planning-race",
  "planning-decline",
  "planning-pause",
  "delivery-history",
] as const;
export type RequirementCheckId = (typeof requirementCheckIds)[number];

const file = "apps/web/src/server/decisions.test.ts";
export const requirementChecks: Record<
  RequirementCheckId,
  { file: string; title: string; label: string }
> = {
  "planning-race": {
    file,
    title:
      "reserves one automatic turn and Decision across runners, with the blocker and project evidence",
    label: "Concurrent planning by two runners",
  },
  "planning-decline": {
    file,
    title:
      "keeps deferred Decisions outstanding and suppresses declined subjects across unrelated changes",
    label: "Deferring and declining decisions",
  },
  "planning-pause": {
    file,
    title:
      "counts turns on start, drops paused results and preserves manual planning",
    label: "Manual planning during a pause or after the daily limit",
  },
  "delivery-history": {
    file,
    title:
      "retains attempt evidence and requirement versions for History and fresh planning claims",
    label: "Delivery history in a fresh planning session",
  },
};
