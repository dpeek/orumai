import { expect, it } from "@effect/vitest";
import { applyLinkChanges, type LinksSnapshot } from "./links-sync-contract.ts";

it("replays saved link changes in sequence and orders the legacy snapshot newest first", () => {
  const first = { id: "a", url: "https://a.example", savedAt: 1 };
  const second = { id: "b", url: "https://b.example", savedAt: 2 };
  const initial: LinksSnapshot = { sequence: 1, links: [first] };
  const added = applyLinkChanges(initial, [
    { _tag: "Upsert", sequence: 2, link: second },
  ]);
  expect(added).toEqual({ sequence: 2, links: [second, first] });

  // Sequences can skip mutations from other accounts.
  const updated = { ...first, savedAt: 4 };
  const replayed = applyLinkChanges(added, [
    { _tag: "Upsert", sequence: 4, link: updated },
    { _tag: "Remove", sequence: 2, id: first.id },
  ]);
  expect(replayed).toEqual({ sequence: 4, links: [updated, second] });
  expect(
    applyLinkChanges(replayed, [
      { _tag: "Remove", sequence: 5, id: second.id },
    ]),
  ).toEqual({ sequence: 5, links: [updated] });
});
