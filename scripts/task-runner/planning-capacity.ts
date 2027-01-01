import { Schema } from "effect";
import { initializeCodex, type openAppServer } from "./codex-server.ts";

// Decode just the fields we need from Codex's account/rateLimits/read.
const Window = Schema.Struct({
  usedPercent: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  resetsAt: Schema.NullOr(Schema.Natural),
});
const Limits = Schema.Struct({
  primary: Schema.NullOr(Window),
  secondary: Schema.NullOr(Window),
  spendControlReached: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  rateLimitReachedType: Schema.optionalKey(Schema.NullOr(Schema.String)),
  individualLimit: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        remainingPercent: Schema.Finite,
        resetsAt: Schema.Natural,
      }),
    ),
  ),
});
const Usage = Schema.Struct({
  ordinaryUsageAllowed: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  rateLimits: Limits,
  rateLimitsByLimitId: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ codex: Schema.optionalKey(Limits) })),
  ),
});

const retryMs = 60_000;

async function readUsage(
  cwd: string,
  signal: AbortSignal,
  openServer: typeof openAppServer,
) {
  const app = openServer(cwd, signal, async () => {});
  try {
    await initializeCodex(app, cwd);
    const raw = await app.request("account/rateLimits/read", {
      excludeResetCreditDetails: true,
    });
    return Schema.decodeUnknownSync(Usage)(raw);
  } finally {
    await app.close();
  }
}

export function planningCapacity(
  cwd: string,
  signal: AbortSignal,
  openServer: typeof openAppServer,
) {
  // A reservation can lose a race. Reuse positive results briefly until a
  // turn is claimed, never across turns.
  let availableUntil = 0;
  let retryAt = 0;
  let retryDelay = retryMs;
  return {
    waiting: () => Date.now() < retryAt,
    claimed() {
      availableUntil = 0;
    },
    async check() {
      if (signal.aborted || Date.now() < retryAt) return false;
      if (Date.now() < availableUntil) return true;
      const probe = AbortSignal.any([signal, AbortSignal.timeout(5_000)]);
      try {
        const usage = await readUsage(cwd, probe, openServer);
        probe.throwIfAborted();
        const limits = usage.rateLimitsByLimitId?.codex ?? usage.rateLimits;
        const { primary, secondary, individualLimit } = limits;
        const exhausted = [primary, secondary].filter(
          (window) => window && window.usedPercent >= 100,
        );
        const spent = individualLimit && individualLimit.remainingPercent <= 0;
        if (
          usage.ordinaryUsageAllowed === false ||
          limits.spendControlReached ||
          limits.rateLimitReachedType ||
          spent ||
          exhausted.length
        ) {
          const reset =
            Math.max(
              spent ? individualLimit.resetsAt : 0,
              ...exhausted.map((window) => window?.resetsAt ?? 0),
            ) * 1_000;
          const now = Date.now();
          retryAt = reset > now ? reset : now + retryMs;
          retryDelay = retryMs;
          return false;
        }
        // A null permission is explicitly unknown. Only older servers omit
        // the field entirely, in which case require a reported usage window.
        if (
          usage.ordinaryUsageAllowed === null ||
          (usage.ordinaryUsageAllowed === undefined && !primary && !secondary)
        )
          throw new Error("Usage permission unavailable.");
        retryDelay = retryMs;
        availableUntil = Date.now() + 2 * retryMs;
        return true;
      } catch {
        retryAt = Date.now() + retryDelay;
        retryDelay = Math.min(5 * retryMs, retryDelay * 2);
        if (signal.aborted) return false;
        // Never include account data or a raw protocol error in runner logs.
        throw new Error(
          "Codex usage unavailable. Automatic planning will retry.",
        );
      }
    },
  };
}
