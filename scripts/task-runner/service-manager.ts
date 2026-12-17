import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import {
  chmod,
  copyFile,
  mkdir,
  open,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import {
  servicePaths,
  type ServiceInfo,
  type RunnerStatus,
} from "./control.ts";
import { bunExecutable } from "./processes.ts";
import { exclusive, liveOwner, LockBusy } from "./runner-lock.ts";
import { drain, runnerStatus } from "./service-client.ts";

type Login = { origin: string; token: string };
const environment = [
  "PATH",
  "HOME",
  "LANG",
  "TMPDIR",
  "USER",
  "SHELL",
  "XDG_STATE_HOME",
  "XDG_CONFIG_HOME",
  "ORUMAI_RUNNER_PROJECTS_FILE",
  "ORUMAI_CHROME_HEADLESS_SHELL",
  "ORUMAI_CHROME",
  "ORUMAI_DEPLOY_ENV_FILE",
  "CODEX_HOME",
  "CODEX_API_KEY",
  "SSH_AUTH_SOCK",
  "GIT_CONFIG_GLOBAL",
  "BUN_INSTALL_CACHE_DIR",
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID",
  "CLOUDFLARE_AUTH_PROFILE",
  "ORUMAI_CLOUDFLARE_WORKER_TAG",
];

async function command(args: string[], cwd: string) {
  const child = Bun.spawn(args, {
    cwd,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (code !== 0)
    throw new Error(err.trim() || `${args[0]} exited with code ${code}.`);
  return out.trim();
}

async function install(source: string, directory: string) {
  const { root } = servicePaths(directory);
  const revision = await command(
    ["git", "rev-parse", "--short=12", "HEAD"],
    source,
  );
  const dirty = await command(
    [
      "git",
      "status",
      "--porcelain",
      "--",
      "scripts",
      "packages",
      "apps",
      "bun.lock",
    ],
    source,
  );
  const version = revision + (dirty ? "-dirty" : "");
  const entry = join(source, "scripts/runner-service.ts");
  if (!(await Bun.file(entry).exists()))
    throw new Error("Start the runner from an updated Orumai checkout.");
  const temporary = join(root, "runner.new");
  await command(
    [
      bunExecutable(),
      "--no-env-file",
      "build",
      entry,
      "--compile",
      "--no-compile-autoload-dotenv",
      "--outfile",
      temporary,
    ],
    source,
  );
  await chmod(temporary, 0o700);
  return { version, temporary };
}

const labelFor = (directory: string) =>
  "run.oru.runner." +
  createHash("sha256").update(directory).digest("hex").slice(0, 12);
const domain = () => `gui/${process.getuid!()}`;

async function unload(directory: string) {
  if (process.platform !== "darwin") return;
  const job = domain() + "/" + labelFor(directory);
  const args = ["/bin/launchctl"];
  if (
    Bun.spawnSync([...args, "print", job], {
      stdout: "ignore",
      stderr: "ignore",
    }).exitCode === 0
  )
    await command([...args, "bootout", job], directory);
}

export function launchAgent(
  directory: string,
  source: string,
  program: string,
  startup: string,
) {
  const { log } = servicePaths(directory);
  const xml = (s: string) =>
    s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${labelFor(directory)}</string>
<key>ProgramArguments</key><array><string>${xml(program)}</string><string>${xml(startup)}</string></array>
<key>EnvironmentVariables</key><dict>
<key>PATH</key><string>${xml(process.env.PATH ?? "/usr/bin:/bin")}</string>
</dict>
<key>WorkingDirectory</key><string>${xml(source)}</string>
<key>RunAtLoad</key><true/>
<key>Umask</key><integer>63</integer>
<key>StandardOutPath</key><string>${xml(log)}</string>
<key>StandardErrorPath</key><string>${xml(log)}</string>
</dict></plist>`;
}

export async function startService(
  directory: string,
  info: ServiceInfo,
  token: string,
  program: string,
) {
  const { root, log } = servicePaths(directory);
  const startup = join(root, "start.sock");
  const env = Object.fromEntries(
    environment.map((name) => [name, process.env[name]]),
  );
  await rm(startup, { force: true });
  let sent = false;
  const handoff = Bun.serve({
    unix: startup,
    fetch(request) {
      if (sent || new URL(request.url).pathname !== "/start")
        return new Response(null, { status: 404 });
      sent = true;
      return Response.json({ directory, info, token, env });
    },
  });
  try {
    await chmod(startup, 0o600);
    await using output = await open(log, "a", 0o600);
    if (process.platform === "darwin") {
      const plist = join(root, "runner.plist");
      await writeFile(
        plist,
        launchAgent(directory, info.source, program, startup),
        { mode: 0o600 },
      );
      await command(
        ["/bin/launchctl", "bootstrap", domain(), plist],
        directory,
      );
    } else {
      const child = spawn(program, [startup], {
        env: { PATH: process.env.PATH, HOME: process.env.HOME },
        cwd: info.source,
        detached: true,
        stdio: ["ignore", output.fd, output.fd],
      });
      await new Promise<void>((resolve, reject) => {
        child.once("error", reject);
        child.once("spawn", resolve);
      });
      child.unref();
    }
    const until = Date.now() + 60_000;
    let connected = false;
    let sentAt = 0;
    while (Date.now() < until) {
      await setTimeout(200);
      const state = await runnerStatus(directory);
      if (state?.phase === "running") return state;
      if (state) connected = true;
      else if (connected) break;
      if (sent && !sentAt) sentAt = Date.now();
      if (sentAt && Date.now() - sentAt > 3000 && !(await liveOwner(directory)))
        break;
    }
    throw new Error(`Runner did not become ready. Check ${log}.`);
  } finally {
    await handoff.stop(true);
    await rm(startup, { force: true });
  }
}

// Concurrent starts wait for the first build and reuse its service.
async function managerLock(root: string, wait: boolean) {
  const until = Date.now() + 60_000;
  for (;;) {
    try {
      return await exclusive(root, "manager");
    } catch (error) {
      if (!wait || !(error instanceof LockBusy) || Date.now() >= until)
        throw error;
      await setTimeout(200);
    }
  }
}

export async function manageRunner(
  directory: string,
  action: "start" | "restart" | "stop",
  login: (origin?: string) => Promise<Login>,
  origin?: string,
): Promise<RunnerStatus | undefined> {
  const { root } = servicePaths(directory);
  await mkdir(root, { recursive: true, mode: 0o700 });
  await chmod(root, 0o700);
  using manager = await managerLock(root, action === "start");
  const state = await runnerStatus(directory);
  if (state && action === "start") {
    if (origin && state.origin !== origin)
      throw new Error(`Already running against ${state.origin}.`);
    return state;
  }
  if (!state) {
    const pid = await liveOwner(directory);
    if (pid)
      throw new Error(
        `Runner PID ${pid} has no control socket. Wait for it to exit before starting the service.`,
      );
  }
  if (action === "stop") {
    if (state) await drain(directory, state);
    else console.log("Runner stopped.");
    await unload(directory);
    return;
  }
  const source =
    state?.source ??
    (await command(["git", "rev-parse", "--show-toplevel"], process.cwd()));
  const auth = await login(state?.origin ?? origin);
  // Build first so a bad checkout cannot take down a healthy service.
  const { version, temporary } = await install(source, directory);
  if (state) await drain(directory, state);
  await unload(directory);
  const program = join(root, "runner");
  await rename(temporary, program);
  const clients = join(directory, "clients");
  await mkdir(clients, { mode: 0o700, recursive: true });
  for (const name of ["workflow-client.ts", "browser-client.ts"])
    await copyFile(
      join(source, "scripts/task-runner", name),
      join(clients, name),
    );
  return startService(
    directory,
    { source, version, origin: auth.origin },
    auth.token,
    program,
  );
}
