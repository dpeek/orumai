import { join } from "node:path";
import { parseArgs } from "node:util";
import { Schema } from "effect";
import {
  currentDevStage,
  currentSeededDevStage,
  defaultDevStage,
  devConfigPath,
  isRestoredStage,
  prepareDev,
  publishSeededDevStage,
  seededDevStage,
  snapshotDevStage,
  StageName,
  startDev,
  waitForWorker,
} from "./dev-local.ts";

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    stage: { type: "string", default: defaultDevStage },
    port: { type: "string", default: "1337" },
    origin: { type: "string" },
    bundled: { type: "boolean", default: false },
    reset: { type: "boolean", default: false },
  },
});
let stage = Schema.decodeUnknownSync(StageName)(values.stage);
if (values.reset && stage !== defaultDevStage)
  throw new Error("--reset applies to the default seeded dev stage.");
const port = Number(values.port);
if (!Number.isInteger(port) || port < 1024 || port > 65535)
  throw new Error("Choose a local port between 1024 and 65535.");
const origin =
  values.origin === undefined ? undefined : URL.parse(values.origin);
if (origin === null || (origin && origin.protocol !== "https:"))
  throw new Error("Choose a valid HTTPS origin for the dev server.");

if (stage === defaultDevStage) {
  stage = values.reset
    ? `${seededDevStage}_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`
    : await currentSeededDevStage();
} else if (stage === snapshotDevStage) {
  const current = await currentDevStage();
  if (!current) throw new Error("Run bun run dev:pull to prepare local dev.");
  stage = current;
}

const config = devConfigPath(stage);
if (isRestoredStage(stage)) {
  if (!(await Bun.file(config).exists()))
    throw new Error(
      "The local snapshot credentials are missing. Run bun run dev:pull again.",
    );
} else {
  await prepareDev(stage);
}

if (values.bundled) {
  console.log("Building bundled web assets for local dev.");
  const build = Bun.spawn([process.execPath, "run", "build"], {
    cwd: join(import.meta.dir, "..", "apps", "web"),
    stdout: "inherit",
    stderr: "inherit",
  });
  const exit = await build.exited;
  if (exit !== 0) process.exit(exit);
}

console.log(`Starting local ${stage}. Sign-in credentials are in ${config}.`);
const child = startDev(stage, port, config, true, {
  ...(origin ? { origin } : {}),
  bundled: values.bundled,
});
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => child.kill(signal));
if (values.reset) {
  try {
    await waitForWorker(stage, child);
    await publishSeededDevStage(stage);
  } catch (error) {
    child.kill("SIGTERM");
    await child.exited;
    throw error;
  }
}
process.exitCode = await child.exited;
