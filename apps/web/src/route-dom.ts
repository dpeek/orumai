import { Effect } from "effect";

export const afterCommit = Effect.callback<void>((resume) => {
  const frame = requestAnimationFrame(() => resume(Effect.void));
  return Effect.sync(() => cancelAnimationFrame(frame));
});

export const focus = (selector: string, options?: FocusOptions) =>
  Effect.sync(() =>
    document.querySelector<HTMLElement>(selector)?.focus(options),
  );

export const clickElement = (selector: string) =>
  Effect.sync(() => document.querySelector<HTMLElement>(selector)?.click());
