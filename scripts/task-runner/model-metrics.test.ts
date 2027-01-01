import { expect, it, vi } from "@effect/vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordExecMetrics, turnMetrics } from "./model-metrics.ts";
import { chatProfile, recoveryProfile } from "./model-policy.ts";

it("counts only fresh responses on the selected thread including repeated usage notifications", () => {
  const metrics = turnMetrics(chatProfile, "current");
  const update = (threadId: string, totalTokens: number, inputTokens: number) =>
    metrics.observe("thread/tokenUsage/updated", {
      threadId,
      tokenUsage: {
        total: { totalTokens },
        last: {
          inputTokens,
          outputTokens: 15,
          cachedInputTokens: 4,
          reasoningOutputTokens: 5,
          secret: "private",
        },
      },
    });
  update("previous", 11000, 500);
  update("current", 10000, 30);
  update("current", 10000, 30);
  update("current", 10040, 25);
  metrics.observe("turn/completed", {
    threadId: "previous",
    turn: { status: "completed" },
  });
  expect(metrics.result().succeeded).toBe(false);
  metrics.observe("turn/completed", {
    threadId: "current",
    turn: { status: "completed" },
  });
  const event = metrics.result();
  expect(event).toMatchObject({
    ...chatProfile,
    succeeded: true,
    durationMs: expect.any(Number),
  });
  expect(event.tokens).toEqual({
    inputTokens: 55,
    outputTokens: 30,
    cachedInputTokens: 8,
    reasoningOutputTokens: 10,
  });
});

it("records bounded exec usage alongside the outcome even when diagnostics are missing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "oru-profile-"));
  try {
    const logPath = join(dir, "codex.jsonl");
    const record = vi.fn(
      async (_phase: string, _event: Record<string, unknown>) => {},
    );
    const attempt = {
      profile: recoveryProfile,
      retry: true,
      startedAt: Date.now(),
      logPath,
      succeeded: false,
    };
    await recordExecMetrics(record, attempt);
    expect(record).toHaveBeenCalledWith(
      "model-turn",
      expect.objectContaining({ tokens: null, succeeded: false }),
    );
    const receipt = {
      type: "turn.completed",
      usage: {
        input_tokens: 320,
        output_tokens: 12,
        cached_input_tokens: 300,
        reasoning_output_tokens: 8,
        privateContent: "private",
      },
    };
    await Bun.write(
      logPath,
      "a".repeat(90000) + "\n" + JSON.stringify(receipt) + "\n{",
    );
    await recordExecMetrics(record, { ...attempt, succeeded: true });
    expect(record.mock.calls[1]?.[1]).toEqual({
      ...recoveryProfile,
      retry: true,
      succeeded: true,
      durationMs: expect.any(Number),
      tokens: {
        inputTokens: 320,
        outputTokens: 12,
        cachedInputTokens: 300,
        reasoningOutputTokens: 8,
      },
    });
    record.mockRejectedValueOnce(new Error("Log unavailable"));
    await recordExecMetrics(record, attempt);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
