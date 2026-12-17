// Installed, bundled entry point. The parent hands off credentials once over a
// private socket so launchd never needs tokens in arguments, logs or its plist.
import { serveRunner, type ServiceInfo } from "./task-runner/control.ts";

const socket = Bun.argv[2];
if (!socket) throw new Error("Start the service with oru runner.");
const response = await fetch("http://localhost/start", {
  unix: socket,
  redirect: "error",
  signal: AbortSignal.timeout(5000),
});
if (!response.ok) throw new Error("No runner startup configuration.");
const { directory, info, token, env } = (await response.json()) as {
  directory: string;
  info: ServiceInfo;
  token: string;
  env: Record<string, string>;
};
Object.assign(process.env, env);
const { runnerStateDirectory } =
  await import("./task-runner/project-runner.ts");
if (runnerStateDirectory !== directory)
  throw new Error("Runner state directory mismatch.");
process.env.ORUMAI_INSTALLED_CLIENTS = directory + "/clients";
const { runTaskRunner } = await import("./task-runner.ts");
await serveRunner(directory, info, (control) =>
  runTaskRunner({ mode: "watch", origin: info.origin, token }, control),
);
