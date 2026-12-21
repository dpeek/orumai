import { expect, it, vi } from "@effect/vitest";
import { Effect, Stream } from "effect";
import { decisionsChanged, planningQueued } from "./decisions-contract.ts";
import { tasksChanged } from "./tasks-contract.ts";
import { changes } from "./workspace-changes.ts";

it("refreshes Decisions on owner notifications, reconnects and foregrounding", async () => {
  const sockets: Socket[] = [];
  class Socket {
    onopen!: () => void;
    onmessage!: (event: { data: string }) => void;
    onclose!: (event: { code: number }) => void;
    constructor() {
      sockets.push(this);
    }
    close() {}
  }
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("fetch", async () => new Response(null, { status: 503 }));
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("document", page);
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), {
      location: new URL("https://fixture.invalid/app/decisions"),
      setInterval: vi.fn(),
      clearInterval: vi.fn(),
      setTimeout: (retry: () => void) => retry(),
      clearTimeout: vi.fn(),
    }),
  );
  const lifetime = new AbortController();
  const collect = (owner: boolean, events: string[]) =>
    Effect.runPromise(
      Stream.runForEach(changes(owner ? "owner" : "member", owner), (event) =>
        Effect.sync(() => {
          if (event === decisionsChanged || event === planningQueued)
            events.push(event);
        }),
      ),
      { signal: lifetime.signal },
    ).catch((error) => {
      if (!lifetime.signal.aborted) throw error;
    });
  const owner: string[] = [];
  const member: string[] = [];
  const streams = [collect(true, owner), collect(false, member)];
  try {
    await vi.waitFor(() => expect(sockets).toHaveLength(2));
    for (const socket of sockets) socket.onopen();
    await vi.waitFor(() => expect(owner).toEqual([decisionsChanged]));
    for (const socket of sockets) {
      socket.onmessage({ data: planningQueued });
      socket.onmessage({ data: decisionsChanged });
    }
    await vi.waitFor(() => expect(owner).toHaveLength(2));
    for (const socket of sockets.slice()) socket.onclose({ code: 1006 });
    sockets[2]!.onopen();
    sockets[3]!.onopen();
    await vi.waitFor(() => expect(owner).toHaveLength(3));
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => expect(owner).toHaveLength(4));
    page.visibilityState = "hidden";
    page.dispatchEvent(new Event("visibilitychange"));
    page.visibilityState = "visible";
    page.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(owner).toHaveLength(5));
    const heartbeat = JSON.stringify({
      kind: "task-run-lease",
      lease: {
        taskId: crypto.randomUUID(),
        runId: crypto.randomUUID(),
        expiresAt: 100,
      },
    });
    for (const socket of sockets.slice(2)) {
      socket.onmessage({ data: heartbeat });
      socket.onmessage({ data: tasksChanged });
    }
    await vi.waitFor(() => expect(owner).toHaveLength(6));
    expect(new Set(owner)).toEqual(new Set([decisionsChanged]));
    expect(member).toEqual([]);
  } finally {
    lifetime.abort();
    await Promise.all(streams);
    vi.unstubAllGlobals();
  }
});
