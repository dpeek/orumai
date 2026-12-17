import { afterEach, expect, it } from "@effect/vitest";
import { vi } from "vitest";
import {
  availableSources,
  readSelection,
  reconcileSelection,
  saveSelection,
  toggleWorkspace,
} from "./active-workspaces.ts";

const personal = {
  workspaceId: crypto.randomUUID(),
  initial: true,
  accessRevision: "a".repeat(32),
};
const team = {
  workspaceId: crypto.randomUUID(),
  initial: false,
  accessRevision: "b".repeat(32),
};
const sources = [personal, team];

afterEach(() => vi.unstubAllGlobals());

it("selects workspaces individually without allowing an empty selection", () => {
  const only = toggleWorkspace(null, sources, personal.workspaceId);
  expect(only).toEqual([team.workspaceId]);
  expect(toggleWorkspace(only, sources, team.workspaceId)).toBe(only);
  expect(toggleWorkspace(only, sources, crypto.randomUUID())).toBe(only);
  const both = toggleWorkspace(only, sources, personal.workspaceId);
  expect(both).toBeNull();
  expect(
    reconcileSelection(both, [
      personal,
      team,
      { ...team, workspaceId: crypto.randomUUID() },
    ]),
  ).toBeNull();
  expect(toggleWorkspace(both, sources, team.workspaceId)).toEqual([
    personal.workspaceId,
  ]);
});

it("keeps a per-account preference and handles bad or unavailable storage", () => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (id: string) => stored.get(id),
    setItem: (id: string, value: string) => stored.set(id, value),
  });
  expect(readSelection("first")).toBeNull();
  saveSelection("first", [team.workspaceId]);
  expect(readSelection("first")).toEqual([team.workspaceId]);
  expect(readSelection("second")).toBeNull();
  saveSelection("first", null);
  expect(readSelection("first")).toBeNull();
  saveSelection("first", ["bad id"]);
  expect(readSelection("first")).toBeNull();
  vi.stubGlobal("localStorage", undefined);
  expect(readSelection("first")).toBeNull();
  expect(() => saveSelection("first", [team.workspaceId])).not.toThrow();
});

it("retains valid choices and falls back to the personal workspace if all choices disappear", () => {
  expect(reconcileSelection(null, sources)).toBeNull();
  const only = [team.workspaceId];
  expect(reconcileSelection(only, sources)).toBe(only);
  expect(reconcileSelection(only, [])).toBe(only);
  expect(reconcileSelection([crypto.randomUUID(), ...only], sources)).toEqual(
    only,
  );
  expect(reconcileSelection([crypto.randomUUID()], [team, personal])).toEqual([
    personal.workspaceId,
  ]);
  expect(reconcileSelection([personal.workspaceId], [team])).toEqual(only);
});

it("distinguishes rechecks from revocations and ignores stale grants", () => {
  const sync = {
    source: team,
    status: "access-lost" as const,
    snapshot: null,
    progress: 0,
  };
  expect(availableSources(sources, { [team.workspaceId]: sync })).toEqual([
    personal,
  ]);
  expect(
    availableSources(sources, {
      [team.workspaceId]: { ...sync, status: "checking-access" },
    }),
  ).toEqual(sources);
  expect(
    availableSources(sources, {
      [team.workspaceId]: {
        ...sync,
        source: { ...team, accessRevision: "c".repeat(32) },
      },
    }),
  ).toEqual(sources);
});
