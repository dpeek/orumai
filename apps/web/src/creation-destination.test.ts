import { expect, it } from "@effect/vitest";
import {
  creationProblems,
  resolveDestination,
} from "./creation-destination.ts";
import {
  binding,
  loaded,
  opened,
  pickProject,
  pickWorkspace,
} from "./creation-draft.ts";

const personal = {
  id: "personal",
  name: "Personal",
  initial: true,
  audience: "[]",
  projects: [],
  tags: [],
};
const studio = {
  id: "studio",
  name: "Studio",
  initial: false,
  audience: '["member"]',
  projects: [{ id: "project", name: "Studio project" }],
  tags: [],
};

it("gives parents priority, requires compatible explicit intent and never falls through from a missing parent", () => {
  const available = [personal, studio];
  expect(
    resolveDestination(available, {
      parents: ["studio"],
      filter: ["personal"],
    }),
  ).toEqual(studio);
  expect(
    resolveDestination(available, {
      parents: ["studio"],
      explicit: "personal",
    }),
  ).toEqual({ error: creationProblems.conflict });
  expect(
    resolveDestination(available, { parents: ["studio", "personal"] }),
  ).toEqual({ error: creationProblems.conflict });
  expect(
    resolveDestination(available, { parents: ["unknown"], global: true }),
  ).toEqual({ error: creationProblems.unavailable });
});

it("uses a single selected workspace or a verified private default and asks in ambiguous and formerly private contexts", () => {
  const available = [personal, studio];
  expect(resolveDestination(available, { filter: ["studio"] })).toEqual(studio);
  expect(resolveDestination(available, { global: true })).toEqual(personal);
  expect(resolveDestination([personal], {})).toEqual(personal);
  expect(
    resolveDestination(available, {
      filter: ["personal", "studio"],
      global: true,
    }),
  ).toEqual({ error: creationProblems.choose });
  expect(resolveDestination([studio], { global: true })).toEqual({
    error: creationProblems.choose,
  });
  const sharedInitial = { ...personal, audience: studio.audience };
  expect(resolveDestination([sharedInitial, studio], { global: true })).toEqual(
    { error: creationProblems.choose },
  );
  expect(resolveDestination([personal], { filter: ["read-only"] })).toEqual({
    error: creationProblems.unavailable,
  });
});

it("pins the draft across later context changes and retries and clears incompatible choices on project change", () => {
  const draft = loaded(opened("task", ["personal"], null, null), [
    personal,
    studio,
  ]);
  expect(binding(draft)?.workspaceId).toBe(personal.id);
  const tagged = { ...draft, tagIds: ["personal-tag"] };
  const projected = pickProject(tagged, "studio/project");
  expect(projected).toMatchObject({
    workspaceId: studio.id,
    tagIds: [],
    notice: "Select tags from the new workspace.",
  });
  const pending = { ...projected, locked: true };
  expect(pickWorkspace(pending, personal.id)).toEqual(pending);
  expect(pickProject(pending, "")).toEqual(pending);
  const revoked = loaded(pending, [personal]);
  expect(binding(revoked)).toBeUndefined();
  expect(revoked.workspaceId).toBe(studio.id);
  expect(
    binding(loaded(pending, [personal, { ...studio, audience: "[]" }])),
  ).toMatchObject({
    workspaceId: studio.id,
    audience: "[]",
  });
});
