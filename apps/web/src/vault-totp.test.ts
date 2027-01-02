import { expect, it, vi } from "@effect/vitest";
import { afterEach, beforeEach } from "vitest";
import { watchTotpScans, watchVerificationCode } from "./vault-totp.ts";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(43_200);
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", new EventTarget());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("previews only a completed scan and clears it on manual edits", () => {
  const input = Object.assign(new EventTarget(), { value: "existing" });
  const editor = new AbortController();
  const preview = vi.fn<(seed: string, lifetime: AbortSignal) => void>();
  const changed = vi.fn();
  watchTotpScans(input, editor.signal, preview);
  input.addEventListener("input", changed);
  input.value = "scanned";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  expect(preview).not.toHaveBeenCalled();
  input.dispatchEvent(new Event("orumai-totp-scanned"));
  expect(changed).toHaveBeenCalledTimes(1);
  const [seed, lifetime] = preview.mock.calls[0]!;
  expect(seed).toBe("scanned");
  expect(lifetime.aborted).toBe(false);
  input.value = "manual";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  expect(lifetime.aborted).toBe(true);
  expect(input.value).toBe("manual");
  expect(preview).toHaveBeenCalledTimes(1);
  editor.abort();
});

it("replaces the previous scan and discards late notifications after leaving the editor", () => {
  const input = Object.assign(new EventTarget(), { value: "first" });
  const editor = new AbortController();
  const previews: AbortSignal[] = [];
  watchTotpScans(input, editor.signal, (_, lifetime) =>
    previews.push(lifetime),
  );
  input.dispatchEvent(new Event("orumai-totp-scanned"));
  input.value = "second";
  input.dispatchEvent(new Event("orumai-totp-scanned"));
  expect(previews.map((signal) => signal.aborted)).toEqual([true, false]);
  editor.abort();
  expect(previews.map((signal) => signal.aborted)).toEqual([true, true]);
  expect(input.value).toBe("");
  input.value = "late";
  input.dispatchEvent(new Event("orumai-totp-scanned"));
  expect(previews).toHaveLength(2);
});

const fixture = async (
  codeAt = async (ms: number) =>
    String(Math.floor(ms / 45_000)).padStart(6, "0"),
) => {
  const generator = { period: 45, codeAt: vi.fn(codeAt) };
  const controller = new AbortController();
  const render = vi.fn();
  const copy = watchVerificationCode(
    Promise.resolve(generator),
    controller.signal,
    render,
  );
  await vi.advanceTimersByTimeAsync(0);
  return { generator, controller, render, copy };
};

it("updates remaining seconds on wall clock boundaries and signs once per period", async () => {
  const { generator, render, copy } = await fixture();
  expect(render).toHaveBeenLastCalledWith({ code: "000000", seconds: 2 });
  await vi.advanceTimersByTimeAsync(800);
  expect(render).toHaveBeenLastCalledWith({ code: "000000", seconds: 1 });
  expect(copy()).toBe("000000");
  expect(generator.codeAt).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1000);
  expect(render).toHaveBeenLastCalledWith({ code: "000001", seconds: 45 });
  expect(generator.codeAt).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(1);
});

it("rechecks the step on copy before timers resume, focus and visibility changes", async () => {
  const { render, copy } = await fixture();
  vi.setSystemTime(90_100);
  expect(await copy()).toBe("000002");
  expect(render).toHaveBeenLastCalledWith({ code: "000002", seconds: 45 });
  vi.setSystemTime(180_020);
  window.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(0);
  expect(render).toHaveBeenLastCalledWith({ code: "000004", seconds: 45 });
  vi.setSystemTime(10_000);
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(0);
  expect(render).toHaveBeenLastCalledWith({ code: "000000", seconds: 35 });
  expect(vi.getTimerCount()).toBe(1);
});

it("discards a result which expired while signing and shares a pending copy", async () => {
  const delayed = Promise.withResolvers<string>();
  const { render, copy, generator } = await fixture(async (ms) =>
    ms < 45_000 ? delayed.promise : "123456",
  );
  const result = copy();
  vi.setSystemTime(45_000);
  delayed.resolve("111111");
  expect(await result).toBe("123456");
  expect(generator.codeAt).toHaveBeenCalledTimes(2);
  expect(render).not.toHaveBeenCalledWith(
    expect.objectContaining({ code: "111111" }),
  );
  expect(render).toHaveBeenLastCalledWith({ code: "123456", seconds: 45 });
});

it("clears the code and timer on lock and does not resume on focus", async () => {
  const { controller, render, copy, generator } = await fixture();
  expect(vi.getTimerCount()).toBe(1);
  controller.abort();
  vi.setSystemTime(99_000);
  window.dispatchEvent(new Event("focus"));
  expect(copy()).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
  expect(render).toHaveBeenLastCalledWith(undefined);
  expect(generator.codeAt).toHaveBeenCalledTimes(1);
});

it("never renders or returns a late code after leaving a login", async () => {
  const delayed = Promise.withResolvers<string>();
  const { controller, render, copy } = await fixture(() => delayed.promise);
  const result = copy();
  controller.abort();
  render.mockClear();
  delayed.resolve("123456");
  expect(await result).toBeUndefined();
  expect(render).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("leaves no code, copy value or timer for an unsupported seed", async () => {
  const render = vi.fn();
  const copy = watchVerificationCode(
    Promise.resolve(undefined),
    new AbortController().signal,
    render,
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(render).toHaveBeenCalledWith(undefined);
  expect(copy()).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});

it("does not start signing if the login closes during key import", async () => {
  const controller = new AbortController();
  const codeAt = vi.fn(async () => "123456");
  const render = vi.fn();
  const copy = watchVerificationCode(
    Promise.resolve({ period: 30, codeAt }),
    controller.signal,
    render,
  );
  controller.abort();
  render.mockClear();
  await vi.advanceTimersByTimeAsync(0);
  expect(copy()).toBeUndefined();
  expect(render).not.toHaveBeenCalled();
  expect(codeAt).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("clears an expired code if generating its replacement fails", async () => {
  const { generator, render, copy } = await fixture();
  generator.codeAt.mockRejectedValueOnce(new Error("Signing unavailable"));
  vi.setSystemTime(45_000);
  expect(await copy()).toBeUndefined();
  expect(render).toHaveBeenLastCalledWith(undefined);
  expect(copy()).toBeUndefined();
  expect(vi.getTimerCount()).toBe(0);
});
