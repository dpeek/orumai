import { afterEach, expect, it } from "@effect/vitest";
import { vi } from "vitest";
import { syncUsage } from "./sync-usage.ts";

vi.mock("./cloudflare-env.ts", () => ({
  cloudflareEnvironment: async () => ({
    CLOUDFLARE_ACCOUNT_ID: "fixture",
    CLOUDFLARE_API_TOKEN: "credential",
  }),
}));
afterEach(() => vi.unstubAllGlobals());

const since = "2026-01-01T00:00:00Z";
const until = "2026-01-02T00:00:00Z";
const range = ["--since", since, "--until", until];
const aggregate = (count: number, interval = count ? 1 : 0) => ({
  success: true,
  result: {
    run: { status: "COMPLETED", dry: true },
    statistics: { abr_level: 1 },
    calculations: [
      { aggregates: [{ count, value: count, sampleInterval: interval }] },
    ],
  },
});

it("counts stateless Worker requests separately from release probes and uses only aggregate filters", async () => {
  const version = crypto.randomUUID();
  const queries: string[] = [];
  const marked: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    expect(url).toBe(
      "https://api.cloudflare.com/client/v4/accounts/fixture/workers/observability/telemetry/query",
    );
    expect(init).toMatchObject({
      method: "POST",
      redirect: "error",
      headers: { authorization: "Bearer credential" },
    });
    const query = JSON.parse(String(init.body));
    expect(query).toMatchObject({
      view: "calculations",
      dry: true,
      chartType: "aggregate",
      ignoreSeries: true,
      timeframe: { from: Date.parse(since), to: Date.parse(until) },
      parameters: {
        datasets: ["cloudflare-workers"],
        filterCombination: "and",
        calculations: [{ operator: "count" }],
      },
    });
    expect(query.parameters.groupBys).toBeUndefined();
    const filters = query.parameters.filters;
    expect(
      filters
        .slice(0, 4)
        .map(({ key, operation, value }: Record<string, unknown>) => [
          key,
          operation,
          value,
        ]),
    ).toEqual([
      ["$workers.scriptName", "eq", "orumai"],
      ["$metadata.type", "eq", "cf-worker-event"],
      ["$workers.eventType", "eq", "fetch"],
      ["$workers.executionModel", "eq", "stateless"],
    ]);
    expect(filters[5]).toMatchObject({
      key: "$workers.scriptVersion.id",
      value: version,
      operation: "eq",
    });
    const { key, operation, value } = filters[4];
    expect(key).toBe("$metadata.trigger");
    expect(operation).toBe(value.endsWith("/") ? "starts_with" : "eq");
    const extra = filters[6];
    queries.push(value);
    if (extra?.key.endsWith("-account")) {
      expect(extra.operation).toBe("exists");
      expect(extra.value).toBeUndefined();
    }
    if (
      extra?.key === "$workers.event.request.headers.x-orumai-items-fallback"
    ) {
      expect(extra).toMatchObject({
        operation: "eq",
        value: "1",
        type: "string",
      });
      marked.push(value);
      return Response.json(aggregate(value === "GET /api/files" ? 3 : 0));
    }
    const count =
      {
        "GET /api/": 50,
        "HEAD /api/files/sync/": extra?.value === 204 ? 2 : 3,
        "GET /api/files/sync/":
          extra?.key === "$workers.event.request.headers.upgrade" ? 4 : 5,
        "GET /api/items/changes": extra?.value === 200 ? 6 : 7,
        "GET /api/task-projects":
          extra?.key === "$workers.event.request.headers.x-orumai-tasks-account"
            ? 1
            : 2,
        "GET /api/files":
          extra?.key === "$workers.event.request.headers.x-orumai-files-account"
            ? 8
            : 9,
        "POST /api/health/replicas": 10,
      }[value as string] ?? 0;
    return Response.json(aggregate(count));
  });
  const report = await syncUsage([...range, "--version", version]);
  expect(report).toMatchObject({
    version,
    apiGets: 50,
    sampled: false,
    legacySync: {
      tasks: { head: 0, get: 0 },
      files: { head: 3, head204: 2, get: 5, websocketUpgrade: 4 },
      links: { head: 0, get: 0 },
    },
    itemChanges: { get: 7, get200: 6 },
    listReads: {
      files: { get: 9, withAccountHeader: 8, markedFallback: 3 },
      projects: { get: 2, withAccountHeader: 1, markedFallback: 0 },
      taskViews: { get: 0, withAccountHeader: 0, markedFallback: 0 },
    },
    releaseProbePosts: 10,
  });
  expect(marked.sort()).toEqual([
    "GET /api/files",
    "GET /api/links",
    "GET /api/tags",
    "GET /api/task-projects",
    "GET /api/task-views",
    "GET /api/tasks/collection",
  ]);
  expect(queries).not.toContain("GET /api/tasks");
  expect(JSON.stringify(report)).not.toContain("credential");
});

it("defaults to all versions and identifies sampling", async () => {
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
    expect(String(init.body)).not.toContain("scriptVersion");
    return Response.json(aggregate(10, 2));
  });
  expect(await syncUsage(range)).toMatchObject({
    version: "all",
    sampled: true,
  });
});

it("refuses empty control windows, partial query runs and errors without exposing API responses", async () => {
  vi.stubGlobal("fetch", async () => Response.json(aggregate(0)));
  await expect(syncUsage(range)).rejects.toThrow("No API GET invocations");
  for (const response of [
    Response.json({ errors: [{ message: "private" }] }, { status: 403 }),
    Response.json({
      success: true,
      result: { ...aggregate(1).result, calculations: [] },
    }),
    Response.json({
      success: true,
      result: { ...aggregate(1).result, run: { status: "FAILED", dry: true } },
    }),
    Response.json(aggregate(-1)),
    Response.json(aggregate(1, 0)),
  ]) {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(Response.json(aggregate(1)))
        .mockResolvedValue(response),
    );
    await expect(syncUsage(range)).rejects.toThrow(
      /^(No reliable|Invalid) aggregate for HEAD \/api\/tasks\/sync\/( \(\d+\))?\.$/,
    );
  }
});

it("requires a valid time range and rejects other Worker selectors before querying", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  for (const args of [
    [],
    ["--since", "2026-02-30T01:00:00Z"],
    ["--since", until, "--until", since],
    [...range, "--version", "invalid"],
    [...range, "--worker", "other"],
  ])
    await expect(syncUsage(args)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});
