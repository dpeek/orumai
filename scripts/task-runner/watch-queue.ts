import { maxProjectSessions } from "../../apps/web/src/task-run-contract.ts";
import {
  isRunnerWake,
  taskRunnerEventsPath,
} from "../../apps/web/src/workspace-change-contract.ts";

const initialRetryMs = 1_000;
const maxRetryMs = 30_000;
// The workspace's DOM types omit Bun's header options.
const BunWebSocket = WebSocket as typeof WebSocket & {
  new (url: URL, options: Bun.WebSocketOptions): WebSocket;
};

export type ProjectWorker = {
  start: () => Promise<{ done: Promise<void> } | undefined>;
  failed: (error: unknown) => void;
};

async function watchProject(
  { start, failed }: ProjectWorker,
  signal: AbortSignal,
  wakes: Set<() => void>,
) {
  // Serialize claims within this project while its claimed sessions run.
  let pending = Promise.withResolvers<void>();
  const wake = () => pending.resolve();
  const active = new Set<Promise<void>>();
  wakes.add(wake);
  wake();
  try {
    while (!signal.aborted) {
      await pending.promise;
      if (signal.aborted) return;
      pending = Promise.withResolvers<void>();
      if (active.size >= maxProjectSessions) continue;
      const attempt = await start().catch((error: unknown) => {
        if (!signal.aborted) failed(error);
        return undefined;
      });
      if (!attempt) continue;
      const done = attempt.done
        .catch((error: unknown) => {
          if (!signal.aborted) failed(error);
        })
        .finally(() => {
          active.delete(done);
          wake();
        });
      active.add(done);
      wake();
    }
  } finally {
    wakes.delete(wake);
    await Promise.allSettled(active);
  }
}

export async function watchTaskQueue({
  origin,
  token,
  signal,
  workers,
  fallbackMs = 60_000,
}: {
  origin: string;
  token: string;
  signal: AbortSignal;
  workers: readonly ProjectWorker[];
  fallbackMs?: number;
}) {
  if (signal.aborted) return;

  const url = new URL(taskRunnerEventsPath, origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  let socket: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let delay = initialRetryMs;
  const wakes = new Set<() => void>();
  const wake = () => {
    for (const project of wakes) project();
  };
  const connect = () => {
    if (signal.aborted) return;
    const connection = new BunWebSocket(url, {
      headers: { authorization: `Bearer ${token}` },
    });
    socket = connection;
    connection.onopen = () => {
      delay = initialRetryMs;
      // A fresh subscription may have missed changes while disconnected.
      wake();
    };
    connection.onmessage = ({ data }) => {
      if (isRunnerWake(data)) wake();
    };
    connection.onclose = () => {
      if (signal.aborted) return;
      retry = setTimeout(connect, delay);
      delay = Math.min(delay * 2, maxRetryMs);
    };
  };

  signal.addEventListener("abort", wake, { once: true });
  const fallback = setInterval(wake, fallbackMs);
  try {
    connect();
    await Promise.all(
      workers.map((worker) => watchProject(worker, signal, wakes)),
    );
  } finally {
    signal.removeEventListener("abort", wake);
    clearInterval(fallback);
    clearTimeout(retry);
    if (socket) {
      socket.onclose = null;
      socket.close();
    }
  }
}
