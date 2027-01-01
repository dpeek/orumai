import { turnMetrics, type UsageNotification } from "./model-metrics.ts";
import {
  chatProfile,
  modelConfigArgs,
  type ModelProfile,
} from "./model-policy.ts";
import { commandEnv } from "./workflow.ts";

type Message = {
  id?: number | string;
  method?: string;
  result?: unknown;
  error?: unknown;
  params?: {
    threadId?: string;
    tokenUsage?: UsageNotification;
    tool?: string;
    arguments?: unknown;
    itemId?: string;
    delta?: string;
    item?: { id: string; type: string; text?: string; phase?: string | null };
    turn?: { id: string; status: string };
  };
};

const permissions = "orumai-chat";
const args = [
  "codex",
  "app-server",
  "--listen",
  "stdio://",
  ...[
    'approval_policy="never"',
    `default_permissions="${permissions}"`,
    `permissions.${permissions}.filesystem={":minimal"="read"}`,
    `permissions.${permissions}.network.enabled=false`,
    'shell_environment_policy.inherit="none"',
    "mcp_servers={}",
    "project_doc_max_bytes=0",
    'web_search="disabled"',
    "features.apps=false",
    "features.plugins=false",
    "features.hooks=false",
    "features.shell_tool=false",
    "features.unified_exec=false",
    "features.multi_agent=false",
    "features.multi_agent_v2=false",
    "features.skill_mcp_dependency_install=false",
  ].flatMap((value) => ["-c", value]),
];

export function openAppServer(
  cwd: string,
  signal: AbortSignal,
  onMessage: (
    message: Message,
    send: (message: object) => void,
  ) => Promise<void>,
  profile: ModelProfile = chatProfile,
  requestId?: string,
) {
  let metrics: ReturnType<typeof turnMetrics> | undefined;
  const child = Bun.spawn(
    [...args, "-c", `model="${profile.model}"`, ...modelConfigArgs(profile)],
    {
      cwd,
      env: {
        ...commandEnv,
        CODEX_HOME: process.env.CODEX_HOME,
        CODEX_API_KEY: process.env.CODEX_API_KEY,
      },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
    },
  );
  let closing: Promise<unknown> | undefined;
  const close = () =>
    (closing ??= (async () => {
      child.stdin.end();
      if (
        await Promise.race([
          child.exited.then(() => true),
          Bun.sleep(1_000).then(() => false),
        ])
      )
        return;
      child.kill("SIGTERM");
      if (
        await Promise.race([
          child.exited.then(() => true),
          Bun.sleep(1_000).then(() => false),
        ])
      )
        return;
      child.kill("SIGKILL");
      await child.exited;
    })());
  const abort = () => {
    void close().catch(() => undefined);
  };
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  let id = 0;
  const pending = new Map<
    number,
    { method: string; response: PromiseWithResolvers<unknown> }
  >();
  const send = (message: object) => {
    child.stdin.write(JSON.stringify(message) + "\n");
    child.stdin.flush();
  };
  const request = async <Result>(
    method: string,
    params: object,
  ): Promise<Result> => {
    const key = ++id;
    const response = Promise.withResolvers<unknown>();
    pending.set(key, { method, response });
    try {
      // Resuming or forking an older chat may restore its saved settings.
      // Select all three explicitly on the new turn as well as at startup.
      if (
        method === "turn/start" &&
        "threadId" in params &&
        typeof params.threadId === "string"
      ) {
        const { model, effort, serviceTier } = profile;
        metrics = turnMetrics(profile, params.threadId, requestId);
        params = { ...params, model, effort, serviceTier };
      }
      send({ method, id: key, params });
      return (await response.promise) as Result;
    } finally {
      pending.delete(key);
    }
  };
  const drained = (async () => {
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of child.stdout) {
      buffer += decoder.decode(chunk, { stream: true });
      let lineEnd: number;
      while ((lineEnd = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, lineEnd);
        buffer = buffer.slice(lineEnd + 1);
        if (!line.trim()) continue;
        const message = JSON.parse(line) as Message;
        if (message.method) {
          metrics?.observe(message.method, message.params);
          await onMessage(message, send);
        } else if (typeof message.id === "number") {
          const request = pending.get(message.id);
          if (message.error)
            request?.response.reject(
              new Error(`Codex App Server rejected ${request.method}.`),
            );
          else request?.response.resolve(message.result);
        }
      }
    }
    throw new Error("Codex App Server disconnected.");
  })().catch((error: unknown) => {
    abort();
    for (const { response } of pending.values()) response.reject(error);
    return error;
  });
  return {
    request,
    send,
    drained,
    async close() {
      signal.removeEventListener("abort", abort);
      await Promise.all([close(), drained]);
      if (metrics) {
        console.log(JSON.stringify(metrics.result()));
        metrics = undefined;
      }
    },
  };
}

export async function initializeCodex(
  app: ReturnType<typeof openAppServer>,
  cwd: string,
) {
  await app.request("initialize", {
    clientInfo: { name: "orumai", version: "1" },
    capabilities: { experimentalApi: true },
  });
  app.send({ method: "initialized" });
  return { cwd, approvalPolicy: "never", permissions };
}
