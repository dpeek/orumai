import type { createTotp } from "@orumai/core/totp";

type VerificationCode = { code: string; seconds: number };

// The Mac writes the seed through the normal input path before notifying
// this editor. Only that notification starts a preview, never manual typing.
export const watchTotpScans = (
  input: EventTarget & { value: string },
  signal: AbortSignal,
  preview: (seed: string, lifetime: AbortSignal) => void,
) => {
  let active: AbortController | undefined;
  const clear = () => {
    active?.abort();
    active = undefined;
  };
  signal.addEventListener(
    "abort",
    () => {
      clear();
      input.value = "";
    },
    { once: true },
  );
  input.addEventListener("input", clear, { signal });
  input.addEventListener(
    "orumai-totp-scanned",
    () => {
      clear();
      if (!input.value) return;
      active = new AbortController();
      preview(input.value, active.signal);
    },
    { signal },
  );
};

// Keep the step, not the countdown, as the source of truth. Browsers can
// suspend timers in background tabs or while the device is asleep.
export const watchVerificationCode = (
  loading: ReturnType<typeof createTotp>,
  signal: AbortSignal,
  render: (value: VerificationCode | "loading" | undefined) => void,
) => {
  let generator: Awaited<typeof loading>;
  let current: { step: number; code: string } | undefined;
  let pending: Promise<string | undefined> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const clear = () => {
    clearTimeout(timer);
    generator = undefined;
    current = undefined;
    render(undefined);
  };

  const refresh = (): string | Promise<string | undefined> | undefined => {
    if (signal.aborted || !generator) return;
    if (pending) return pending;
    clearTimeout(timer);
    const now = Date.now();
    const period = generator.period * 1000;
    const step = Math.floor(now / period);
    if (current?.step !== step) {
      render("loading");
      pending = generator.codeAt(now).then(
        (code) => {
          pending = undefined;
          if (signal.aborted) return;
          current = { step, code };
          // Signing may itself have crossed the boundary.
          return refresh();
        },
        () => {
          pending = undefined;
          if (!signal.aborted) clear();
          return undefined;
        },
      );
      return pending;
    }
    const seconds = Math.ceil(((step + 1) * period - now) / 1000);
    render({ code: current.code, seconds });
    timer = setTimeout(refresh, 1000 - (now % 1000));
    return current.code;
  };

  signal.addEventListener("abort", clear, { once: true });
  void loading.then(
    (value) => {
      if (signal.aborted) return;
      if (!value) return clear();
      generator = value;
      window.addEventListener("focus", refresh, { signal });
      window.addEventListener("pageshow", refresh, { signal });
      document.addEventListener("visibilitychange", refresh, { signal });
      refresh();
    },
    () => {
      if (!signal.aborted) clear();
    },
  );
  return refresh;
};
