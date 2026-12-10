import {
  chmod,
  mkdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { Schema } from "effect";
import { devFixtureEmail, devFixturePassword } from "./dev-fixture-login.ts";

export const localDirectory = join(import.meta.dir, "..", ".alchemy");
export const defaultDevStage = "dev";
export const snapshotDevStage = "prod_snapshot";
export const seededDevStage = "dev_seeded";
export const seededRunnerStage = "runner_seeded";
export const StageName = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z0-9_-]+$/u),
);
export const devState = join(localDirectory, "dev-pull");
export const devPointer = join(devState, "current.json");
// Previously restored stages can still be selected by the current pointer.
export const isRestoredStage = (stage: string) =>
  /^(?:dev|prod_snapshot)_[a-f0-9]{12}$/u.test(stage);
export const isSeededStage = (stage: string) =>
  stage === seededRunnerStage || /^dev_seeded(?:_[a-f0-9]{12})?$/u.test(stage);

const seededPointer = join(localDirectory, "dev-seeded-current.json");

export const currentSeededDevStage = async () => {
  const pointer = Bun.file(seededPointer);
  if (!(await pointer.exists())) return seededDevStage;
  const stage: unknown = await pointer.json();
  if (
    typeof stage !== "string" ||
    !isSeededStage(stage) ||
    stage === seededRunnerStage
  )
    throw new Error(
      "The seeded dev stage is invalid. Run bun run dev --reset to create a fresh stage.",
    );
  return stage;
};

export const publishSeededDevStage = async (stage: string) => {
  const temporary = join(localDirectory, `${stage}.json`);
  try {
    await writeFile(temporary, JSON.stringify(stage) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
    await rename(temporary, seededPointer);
  } finally {
    await rm(temporary, { force: true });
  }
};

export const currentDevStage = async () => {
  const pointer = await readFile(devPointer, "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    },
  );
  if (pointer === undefined) return undefined;
  const parsed: unknown = JSON.parse(pointer);
  const stage =
    typeof parsed === "object" && parsed !== null && "stage" in parsed
      ? parsed.stage
      : undefined;
  if (typeof stage !== "string" || !isRestoredStage(stage))
    throw new Error(
      "The local dev stage is invalid. Run bun run dev:pull again.",
    );
  return stage;
};

export const devConfigPath = (stage: string) =>
  join(
    localDirectory,
    stage === "mail_sample" ? "mail-sample.env" : stage + ".env",
  );

const secret = () =>
  crypto.getRandomValues(new Uint8Array(32)).toBase64({
    alphabet: "base64url",
    omitPadding: true,
  });

export const prepareDev = async (stage: string, email = devFixtureEmail) => {
  if (/[\r\n"\\]/u.test(email))
    throw new Error(
      "The owner email cannot be written to a local environment file.",
    );
  await mkdir(localDirectory, { recursive: true, mode: 0o700 });
  const config = devConfigPath(stage);
  const password = isSeededStage(stage) ? devFixturePassword : secret();
  try {
    await writeFile(
      config,
      [
        "OWNER_EMAIL=" + JSON.stringify(email),
        "OWNER_PASSWORD=" + password,
        "AUTH_SECRET=" + secret(),
        "MCP_OAUTH_SECRET=" + secret(),
        "",
      ].join("\n"),
      { flag: "wx", mode: 0o600 },
    );
  } catch (error) {
    if (
      isRestoredStage(stage) ||
      (error as NodeJS.ErrnoException).code !== "EEXIST"
    )
      throw error;
  }
  await chmod(config, 0o600);
  return { config, password };
};

export const startDev = (
  stage: string,
  port: number,
  config: string,
  interactive: boolean,
  { origin, bundled }: { origin?: URL; bundled?: boolean } = {},
) => {
  // Local workers must use local credentials and services, including on a
  // machine with production settings in its shell environment.
  const env = Object.fromEntries(
    [
      "PATH",
      "HOME",
      "TMPDIR",
      "TERM",
      "COLORTERM",
      "USER",
      "SHELL",
      "ALCHEMY_HOME",
      "XDG_STATE_HOME",
    ].flatMap((key) => (process.env[key] ? [[key, process.env[key]!]] : [])),
  );
  return Bun.spawn(
    [
      "node",
      "node_modules/alchemy/bin/cli.js",
      "dev",
      "--stage",
      stage,
      "--env-file",
      config,
    ],
    {
      cwd: join(import.meta.dir, ".."),
      env: {
        ...env,
        ONEAPP_DEV_PORT: String(port),
        ...(bundled ? { ONEAPP_DEV_BUNDLED: "true" } : {}),
        ...(origin
          ? {
              ONEAPP_DEV_ORIGIN: origin.origin,
              __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: origin.hostname,
            }
          : {}),
        ...((stage === "runner" || stage === seededRunnerStage) &&
        process.platform === "darwin"
          ? { ONEAPP_DEV_WATCH_POLLING: "true" }
          : {}),
        ...(isRestoredStage(stage) ? { ONEAPP_DEV_SNAPSHOT: "true" } : {}),
        ...(isSeededStage(stage) ? { ONEAPP_DEV_SEEDED: "true" } : {}),
      },
      stdin: interactive ? "inherit" : "ignore",
      stdout: "inherit",
      stderr: "inherit",
    },
  );
};

export const localStageState = (stage: string) =>
  join(localDirectory, "state", "OneApp", stage);

export const waitForWorker = async (
  stage: string,
  child: ReturnType<typeof startDev>,
) => {
  const workerState = Bun.file(join(localStageState(stage), "Web.json"));
  const deadline = Date.now() + 120_000;
  while (
    Date.now() < deadline &&
    child.exitCode === null &&
    child.signalCode === null
  ) {
    const state = await workerState.json().catch((error: unknown) => {
      if (
        error instanceof SyntaxError ||
        (error as NodeJS.ErrnoException).code === "ENOENT"
      )
        return undefined; // Alchemy can be writing this file as we poll.
      throw error;
    });
    if (state?.providerMode === "local" && state.attr?.url) {
      const url = new URL(state.attr.url);
      if (url.protocol !== "http:" || url.hostname !== "localhost" || !url.port)
        throw new Error("The local Worker must listen on localhost.");
      try {
        const response = await fetch(new URL("/api/health", url), {
          redirect: "error",
          signal: AbortSignal.timeout(1000),
        });
        const ready = response.ok;
        await response.body?.cancel();
        if (ready) return url.origin;
      } catch {
        // The dev proxy can start listening just after state is saved.
      }
    }
    await Bun.sleep(250);
  }
  throw new Error("The local Worker failed to start.");
};
