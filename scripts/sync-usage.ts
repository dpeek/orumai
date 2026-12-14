import { Schema } from "effect";
import { parseArgs } from "node:util";
import { itemsFallbackHeader } from "../apps/web/src/item-sync-contract.ts";
import { cloudflareEnvironment } from "./cloudflare-env.ts";

const usage =
  "Usage: bun --env-file=.env.production scripts/sync-usage.ts --since <UTC timestamp> [--until <UTC timestamp>] [--version <Worker UUID>]";

const timestamp = (value?: string) => {
  if (!value || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value))
    throw new Error(usage);
  const time = Date.parse(value);
  if (
    !Number.isFinite(time) ||
    new Date(time).toISOString().slice(0, 19) !== value.slice(0, 19)
  )
    throw new Error(usage);
  return time;
};

const Aggregate = Schema.Struct({
  count: Schema.Natural,
  value: Schema.Natural,
  sampleInterval: Schema.Finite,
});
const valid = Schema.is(
  Schema.Struct({
    success: Schema.Literal(true),
    result: Schema.Struct({
      run: Schema.Struct({
        status: Schema.Literal("COMPLETED"),
        dry: Schema.Literal(true),
      }),
      statistics: Schema.Struct({ abr_level: Schema.Natural }),
      calculations: Schema.Tuple([
        Schema.Struct({ aggregates: Schema.Tuple([Aggregate]) }),
      ]),
    }),
  }),
);
const filter = (key: string, value: string | number, operation = "eq") => ({
  key,
  value,
  operation,
  type: typeof value,
});
const workerVersion = Schema.is(Schema.String.check(Schema.isUUID()));

export const syncUsage = async (args: string[]) => {
  const { values } = parseArgs({
    args,
    options: {
      since: { type: "string" },
      until: { type: "string" },
      version: { type: "string" },
    },
  });
  const from = timestamp(values.since);
  const now = Date.now();
  const to = values.until === undefined ? now : timestamp(values.until);
  const { version } = values;
  if (
    from < 0 ||
    from >= to ||
    to > now ||
    (version !== undefined && !workerVersion(version))
  )
    throw new Error(usage);

  const env = await cloudflareEnvironment();
  const account = encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID!);
  const url = `https://api.cloudflare.com/client/v4/accounts/${account}/workers/observability/telemetry/query`;
  let sampled = false;
  // Match invocation triggers server-side. Never request event payloads or
  // group by paths, account headers or any other identifying fields.
  const count = async (
    trigger: string,
    extra?:
      | ReturnType<typeof filter>
      | { key: string; type: "string"; operation: "exists" },
  ) => {
    const filters = [
      filter("$workers.scriptName", "orumai"),
      filter("$metadata.type", "cf-worker-event"),
      filter("$workers.eventType", "fetch"),
      // Release checks call the Durable Objects directly.
      filter("$workers.executionModel", "stateless"),
      filter(
        "$metadata.trigger",
        trigger,
        trigger.endsWith("/") ? "starts_with" : "eq",
      ),
      ...(version ? [filter("$workers.scriptVersion.id", version)] : []),
      ...(extra ? [extra] : []),
    ];
    const response = await fetch(url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
      headers: {
        authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        queryId: "orumai-sync-usage",
        timeframe: { from, to },
        view: "calculations",
        chartType: "aggregate",
        ignoreSeries: true,
        dry: true,
        parameters: {
          datasets: ["cloudflare-workers"],
          calculations: [{ operator: "count" }],
          filterCombination: "and",
          filters,
        },
      }),
    }).catch(() => null);
    const body: unknown = response?.ok
      ? await response.json().catch(() => null)
      : null;
    if (!valid(body))
      throw new Error(
        `No reliable aggregate for ${trigger} (${response?.status ?? "network failure"}).`,
      );
    const { statistics, calculations } = body.result;
    const { count, value, sampleInterval } = calculations[0].aggregates[0];
    if (
      count !== value ||
      (count > 0 && sampleInterval < 1) ||
      statistics.abr_level < 1
    )
      throw new Error(`Invalid aggregate for ${trigger}.`);
    sampled ||= sampleInterval > 1 || statistics.abr_level > 1;
    return count;
  };
  const apiGets = await count("GET /api/");
  if (!apiGets)
    throw new Error(
      "No API GET invocations found. Check the time range, Worker version and log coverage.",
    );

  const status = (code: number) => filter("$metadata.statusCode", code);
  const legacy = async (path: string) => {
    const [head, head204, get, websocketUpgrade] = await Promise.all([
      count(`HEAD ${path}`),
      count(`HEAD ${path}`, status(204)),
      count(`GET ${path}`),
      count(
        `GET ${path}`,
        filter(
          "$workers.event.request.headers.upgrade",
          "(?i)^websocket$",
          "regex",
        ),
      ),
    ]);
    return { head, head204, get, websocketUpgrade };
  };
  const list = async (path: string, header: string) => {
    const [get, withAccountHeader, markedFallback] = await Promise.all([
      count(`GET ${path}`),
      count(`GET ${path}`, {
        key: `$workers.event.request.headers.${header}`,
        type: "string",
        operation: "exists",
      }),
      count(
        `GET ${path}`,
        filter(`$workers.event.request.headers.${itemsFallbackHeader}`, "1"),
      ),
    ]);
    return { get, withAccountHeader, markedFallback };
  };
  const legacySync = {
    tasks: await legacy("/api/tasks/sync/"),
    files: await legacy("/api/files/sync/"),
    links: await legacy("/api/links/sync/"),
  };
  const listReads = {
    tasks: await list("/api/tasks/collection", "x-orumai-tasks-account"),
    files: await list("/api/files", "x-orumai-files-account"),
    links: await list("/api/links", "x-orumai-links-account"),
    tags: await list("/api/tags", "x-orumai-items-account"),
    projects: await list("/api/task-projects", "x-orumai-tasks-account"),
    taskViews: await list("/api/task-views", "x-orumai-items-account"),
  };
  const [get, get200, releaseProbePosts] = await Promise.all([
    count("GET /api/items/changes"),
    count("GET /api/items/changes", status(200)),
    count("POST /api/health/replicas"),
  ]);
  return {
    worker: "orumai",
    version: version ?? "all",
    since: new Date(from).toISOString(),
    until: new Date(to).toISOString(),
    sampled,
    apiGets,
    legacySync,
    itemChanges: { get, get200 },
    listReads,
    releaseProbePosts,
    limitations: [
      "Counts describe logged requests. Sampling, retention, delayed ingestion and open sockets can hide usage. Zero is inconclusive.",
      "Upgrade attempts are a subset of GETs and do not establish successful subscriptions.",
      "List reads include other clients. Only builds that send the fallback marker can contribute to markedFallback, and missing or redacted headers can hide it.",
    ],
  };
};

if (import.meta.main)
  console.log(JSON.stringify(await syncUsage(Bun.argv.slice(2)), null, 2));
