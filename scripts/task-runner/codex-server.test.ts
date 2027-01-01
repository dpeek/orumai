import { expect, it, vi } from "@effect/vitest";
import { openAppServer } from "./codex-server.ts";
import { chatProfile, planningProfile } from "./model-policy.ts";

it.each([chatProfile, planningProfile("review")])(
  "overrides inherited settings at launch and on a resumed $kind turn",
  async (profile) => {
    const requests: { method: string; params: object }[] = [];
    let output!: ReadableStreamDefaultController<Uint8Array>;
    const stdout = new ReadableStream<Uint8Array>({
      start(controller) {
        output = controller;
      },
    });
    const send = (message: object) =>
      output.enqueue(new TextEncoder().encode(JSON.stringify(message) + "\n"));
    const stdin = {
      write(data: string) {
        const request = JSON.parse(data);
        requests.push(request);
        send({
          id: request.id,
          result: { model: "previous", reasoningEffort: "ultra" },
        });
        if (request.method === "turn/start")
          send({
            method: "turn/completed",
            params: { threadId: "t", turn: { id: "r", status: "completed" } },
          });
      },
      flush() {},
      end() {
        output.close();
      },
    };
    const spawn = vi.spyOn(Bun, "spawn").mockReturnValue({
      stdout,
      stdin,
      exited: Promise.resolve(0),
    } as unknown as ReturnType<typeof Bun.spawn>);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const app = openAppServer(
        ".",
        new AbortController().signal,
        async () => {},
        profile,
        "request-id",
      );
      try {
        await app.request("thread/resume", { threadId: "t" });
        await app.request("turn/start", {
          threadId: "t",
          input: [],
          effort: "ultra",
        });
      } finally {
        await app.close();
      }
      const { model, effort, serviceTier } = profile;
      expect(spawn.mock.calls[0]?.[0]).toEqual(
        expect.arrayContaining([
          `model="${model}"`,
          `model_reasoning_effort="${effort}"`,
          `service_tier="${serviceTier}"`,
          'approval_policy="never"',
          "features.shell_tool=false",
          "features.multi_agent=false",
        ]),
      );
      expect(requests[1]).toMatchObject({
        method: "turn/start",
        params: { threadId: "t", input: [], model, effort, serviceTier },
      });
      expect(log).toHaveBeenCalledTimes(1);
      expect(JSON.parse(log.mock.calls[0]![0])).toMatchObject({
        ...profile,
        requestId: "request-id",
        succeeded: true,
        tokens: null,
      });
    } finally {
      spawn.mockRestore();
      log.mockRestore();
    }
  },
);
