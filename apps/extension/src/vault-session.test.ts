import { afterEach, expect, it, vi } from "vitest";
import {
  lockVaultSession,
  readVaultSession,
  withExtensionLock,
  withVaultSession,
  writeVaultSession,
} from "./vault-session.ts";

afterEach(() => vi.unstubAllGlobals());

it("shares an unlock across popups and rejects work from before a lock", async () => {
  let stored: Record<string, unknown> = {};
  vi.stubGlobal("chrome", {
    storage: {
      session: {
        get: async () => structuredClone(stored),
        set: async (values: Record<string, unknown>) => {
          stored = structuredClone(values);
        },
      },
    },
  });
  vi.stubGlobal("navigator", {
    locks: { request: (_name: string, work: () => unknown) => work() },
  });

  const unlock = {
    binding: "connection and vault",
    key: "session key",
  };
  const initial = await readVaultSession();
  const first = await withVaultSession(initial.id, () =>
    writeVaultSession(unlock),
  );
  expect(await readVaultSession()).toEqual({ id: first, unlock });

  const ready = Promise.withResolvers<void>();
  const copy = vi.fn(async () => {});
  const pendingCopy = ready.promise.then(() => withVaultSession(first!, copy));
  await lockVaultSession();
  expect(await readVaultSession()).toMatchObject({ unlock: null });

  const next = await withExtensionLock(() => writeVaultSession(unlock));
  ready.resolve();
  await pendingCopy;
  expect(copy).not.toHaveBeenCalled();
  expect(await readVaultSession()).toEqual({ id: next, unlock });

  await lockVaultSession();
  const pendingUnlock = await readVaultSession();
  await lockVaultSession();
  await withVaultSession(pendingUnlock.id, () => writeVaultSession(unlock));
  expect(await readVaultSession()).toMatchObject({ unlock: null });

  stored = {}; // Chrome discards session storage when the browser quits.
  expect(await readVaultSession()).toEqual({ id: null, unlock: null });
});
