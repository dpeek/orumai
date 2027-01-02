import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  buildAdHoc,
  buildSigned,
  devPort,
  snapshot,
  testRelease,
} from "./build.ts";
import {
  assertStopped,
  dailyID,
  devID,
  directory,
  info,
  moveBundle,
  signingTeam,
  verifySigned,
} from "./bundles.ts";
import {
  activate,
  checkUpdate,
  installPaths,
  operations,
  rollback,
  temporary,
} from "./install.ts";
import { NoPublishedApp, prepareUpdate } from "./revision.ts";

const apple = resolve(import.meta.dir, "..");
const root = resolve(apple, "../..");

function localRevision() {
  const sha = execFileSync("git", ["rev-parse", "--verify", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  }).trim();
  if (!/^[0-9a-f]{40}$/.test(sha))
    throw new Error("Expected a local Git checkout.");
  return "local-" + sha;
}

function developmentBuild(port: number) {
  const output = resolve(
    process.env.ORUMAI_APPLE_OUTPUT_DIR || join(apple, "dist"),
  );
  mkdirSync(output, { recursive: true });
  const folder = realpathSync(output);
  const target = join(folder, "Orumai Dev.app");
  function validate() {
    if (!directory(target)) return false;
    const details = info(target);
    if (
      details.CFBundleIdentifier !== devID ||
      details.CFBundleExecutable !== "Orumai"
    )
      throw new Error("Refusing to replace a different app at " + target);
    assertStopped(target);
    return true;
  }
  validate();
  const team = signingTeam(devID);
  temporary(folder, (stage) => {
    const candidate = join(stage, "Orumai Dev.app");
    if (team) {
      buildSigned(
        apple,
        candidate,
        team,
        { revision: localRevision(), digest: snapshot(apple) },
        port,
      );
    } else {
      console.log("Building local Dev without device unlock or AutoFill.");
      buildAdHoc(apple, candidate, port);
    }
    moveBundle(candidate, target, validate());
  });
  console.log("Built " + target);
  return target;
}

async function runDevelopment(bundle: string, port: number) {
  const origin = "http://localhost:" + port;
  async function ready(starting = false) {
    try {
      const response = await fetch(origin + "/api/health", {
        redirect: "error",
        signal: AbortSignal.timeout(starting ? 1500 : 12_000),
      });
      if (
        response.ok &&
        ((await response.json()) as { ok?: unknown }).ok === true
      )
        return true;
    } catch (error) {
      // An existing Worker can take a few seconds to compile its first request.
      // Only a refused connection indicates we should start a new one.
      if ((error as NodeJS.ErrnoException).code === "ECONNREFUSED")
        return false;
    }
    if (starting) return false;
    throw new Error("Couldn’t confirm the existing Orumai Worker at " + origin);
  }
  const launch = () => execFileSync("/usr/bin/open", [bundle]);
  if (await ready()) {
    console.log("Using the existing local Worker at " + origin);
    launch();
    return;
  }
  const server = Bun.spawn(
    [process.execPath, "run", "dev", "--port", String(port)],
    {
      cwd: root,
      stdout: "inherit",
      stderr: "inherit",
    },
  );
  const stop = () => {
    if (server.exitCode === null) server.kill("SIGTERM");
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const deadline = Date.now() + 120_000;
    while (!(await ready(true))) {
      if (
        server.exitCode !== null ||
        server.signalCode !== null ||
        Date.now() > deadline
      )
        throw new Error("The local Worker failed to start at " + origin);
      await Bun.sleep(400);
    }
    console.log("Opening Orumai Dev. Ctrl+C stops this local Worker.");
    launch();
    await server.exited;
  } finally {
    stop();
    await server.exited;
  }
}

async function daily(action: "install" | "update" | "rollback") {
  const team = signingTeam(dailyID);
  if (!team)
    throw new Error(
      "Configure the Mac Release app and provider in Xcode or set DEVELOPMENT_TEAM.",
    );
  const paths = installPaths(
    process.env.ORUMAI_APPLE_APPLICATIONS_DIR ||
      join(homedir(), "Applications"),
  );
  const inspect = (path: string, allowExpired: boolean) =>
    verifySigned(path, dailyID, team, allowExpired);
  const ops = operations(inspect);
  if (action === "rollback") {
    rollback(paths, ops);
    console.log("Restored " + paths.target);
    return;
  }
  const installed = directory(paths.target)
    ? inspect(paths.target, true)
    : undefined;
  const work = mkdtempSync(join(tmpdir(), "orumai-mac-"));
  try {
    const published =
      action === "update" ? await prepareUpdate(root, work) : undefined;
    const source = join(work, "apple");
    const next = {
      revision: published?.revision ?? localRevision(),
      digest: snapshot(published?.appleDir ?? apple, source),
    };
    if (installed && published)
      checkUpdate(installed, next, published.isAncestor);
    if (
      installed?.digest === next.digest &&
      installed.expires > Date.now() + 30 * 86400_000
    ) {
      console.log("The installed Mac app already matches these Apple sources.");
      return;
    }
    assertStopped(paths.target);
    console.log("Testing the Mac app from " + next.revision);
    testRelease(source);
    temporary(resolve(paths.target, ".."), (stage) => {
      const candidate = join(stage, "Orumai.app");
      buildSigned(source, candidate, team, next);
      activate(paths, candidate, ops);
    });
    console.log("Installed " + paths.target);
    if (installed)
      console.log("Restore the previous app with bun run apple:rollback.");
  } catch (error) {
    if (installed && error instanceof NoPublishedApp) {
      console.log("Keeping the installed app. " + error.message);
      return;
    }
    throw error;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

try {
  const action = process.argv[2];
  if (process.platform !== "darwin")
    throw new Error("The Apple apps require macOS.");
  if (process.argv.length !== 3)
    throw new Error("Expected a single Apple command.");
  if (action === "dev" || action === "build") {
    const port = devPort();
    const bundle = developmentBuild(port);
    if (action === "dev") await runDevelopment(bundle, port);
  } else if (
    action === "install" ||
    action === "update" ||
    action === "rollback"
  ) {
    await daily(action);
  } else throw new Error("Expected build, dev, install, update or rollback.");
} catch (error) {
  console.error(
    error instanceof Error ? error.message : "Apple command failed.",
  );
  process.exitCode = 1;
}
