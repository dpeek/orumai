import type { ModelProfile } from "./model-policy.ts";

// Only copy numeric counters. Neither tool output nor account data belongs in
// the runner's activity log, even when the input comes from a failed session.
function usage(value: unknown) {
  if (!value || typeof value !== "object") return null;
  const fields = value as Record<string, unknown>;
  const count = (camel: string, snake: string) => {
    const n = fields[camel] ?? fields[snake];
    return typeof n === "number" && Number.isSafeInteger(n) && n >= 0
      ? n
      : null;
  };
  const inputTokens = count("inputTokens", "input_tokens");
  const outputTokens = count("outputTokens", "output_tokens");
  if (inputTokens === null || outputTokens === null) return null;
  return {
    inputTokens,
    outputTokens,
    cachedInputTokens: count("cachedInputTokens", "cached_input_tokens"),
    reasoningOutputTokens: count(
      "reasoningOutputTokens",
      "reasoning_output_tokens",
    ),
  };
}

async function execUsage(path: string) {
  // A single exec (or resume) ends in turn.completed. Avoid loading the
  // potentially very large transcript just to read its final receipt.
  const file = Bun.file(path);
  const tail = await file.slice(Math.max(0, file.size - 65536)).text();
  for (const line of tail.split("\n").reverse()) {
    if (!line.includes('"turn.completed"')) continue;
    try {
      const event = JSON.parse(line);
      if (event.type === "turn.completed") return usage(event.usage);
    } catch {
      // The first line may be partial, or an interrupted write incomplete.
    }
  }
  return null;
}

export type ExecMetrics = {
  profile: ModelProfile;
  startedAt: number;
  logPath: string;
  succeeded: boolean;
  retry: boolean;
};

export async function recordExecMetrics(
  record: (phase: string, detail: Record<string, unknown>) => Promise<void>,
  { profile, startedAt, logPath, succeeded, retry }: ExecMetrics,
) {
  const durationMs = Date.now() - startedAt;
  const tokens = await execUsage(logPath).catch(() => null);
  // Missing diagnostics must never interrupt publication or recovery.
  await record("model-turn", {
    ...profile,
    durationMs,
    retry,
    succeeded,
    tokens,
  }).catch(() => {});
}

export type UsageNotification = {
  total?: { totalTokens?: number };
  last?: unknown;
};

// App-server totals cover the whole thread. Count each fresh model response
// once so a resumed chat doesn't get charged for its earlier turns again.
export function turnMetrics(
  profile: ModelProfile,
  threadId: string,
  requestId?: string,
) {
  const startedAt = Date.now();
  let lastTotal = -1;
  let tokens: ReturnType<typeof usage> = null;
  let succeeded = false;
  return {
    observe(
      method: string,
      params?: {
        threadId?: string;
        tokenUsage?: UsageNotification;
        turn?: { status: string };
      },
    ) {
      if (params?.threadId !== threadId) return;
      if (method === "turn/completed")
        succeeded = params.turn?.status === "completed";
      if (method !== "thread/tokenUsage/updated") return;
      const total = params.tokenUsage?.total?.totalTokens;
      const sample = usage(params.tokenUsage?.last);
      if (!sample || typeof total !== "number" || total <= lastTotal) return;
      lastTotal = total;
      if (!tokens) {
        tokens = sample;
        return;
      }
      tokens.inputTokens += sample.inputTokens;
      tokens.outputTokens += sample.outputTokens;
      tokens.cachedInputTokens = sum(
        tokens.cachedInputTokens,
        sample.cachedInputTokens,
      );
      tokens.reasoningOutputTokens = sum(
        tokens.reasoningOutputTokens,
        sample.reasoningOutputTokens,
      );
    },
    result() {
      return {
        at: new Date().toISOString(),
        phase: "model-turn",
        ...profile,
        requestId,
        succeeded,
        durationMs: Date.now() - startedAt,
        tokens,
      };
    },
  };
}

function sum(a: number | null, b: number | null) {
  return a === null || b === null ? null : a + b;
}
