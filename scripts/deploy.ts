import { join } from "node:path";
import { cloudflareEnvironment } from "./cloudflare-env.ts";
import { commandEnv } from "./task-runner/workflow.ts";

const build = Bun.spawn([process.execPath, "--no-env-file", "./build.ts"], {
  cwd: join(import.meta.dir, "..", "apps", "web"),
  env: commandEnv,
  stdin: "inherit",
  stdout: "inherit",
  stderr: "inherit",
});
const buildExit = await build.exited;
if (buildExit !== 0) process.exit(buildExit);

const deploy = Bun.spawn(
  [process.execPath, "run", "alchemy", "deploy", ...process.argv.slice(2)],
  {
    env: await cloudflareEnvironment({ deploy: true }),
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  },
);
process.exitCode = await deploy.exited;
