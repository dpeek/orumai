import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dependencies } from "../package.json";
import { toolExecutable } from "./executable.ts";

type Tool = "browser" | "desktop";

function managedBrowser(env: NodeJS.ProcessEnv) {
  return env.ORUMAI_BROWSER ?? env.ORUMAI_SESSION_BROWSER;
}

function browserSessions(env: NodeJS.ProcessEnv) {
  const prefix = "ORUMAI_SESSION_BROWSER_";
  return Object.keys(env)
    .filter((key) => key.startsWith(prefix) && env[key])
    .sort(
      (a, b) =>
        Number(env[b] === managedBrowser(env)) -
          Number(env[a] === managedBrowser(env)) || a.localeCompare(b),
    )
    .map((key) => key.slice(prefix.length).toLowerCase());
}

export function tools(env: NodeJS.ProcessEnv) {
  const browser = managedBrowser(env);
  const sessions = browser ? browserSessions(env) : [];
  const runner =
    browser !== undefined ||
    env.ORUMAI_SESSION_DIR !== undefined ||
    env.ORUMAI_WORKFLOW !== undefined ||
    env.ORUMAI_WORKFLOW_SESSION !== undefined;
  return {
    browser: {
      package: "agent-browser",
      version: dependencies["agent-browser"],
      mode: browser ? "managed" : runner ? "unavailable" : "local",
      guide: "oru browser guide",
      ...(sessions.length ? { sessions } : {}),
    },
    desktop: {
      package: "agent-desktop",
      version: dependencies["agent-desktop"],
      mode: runner ? "unavailable" : "local",
      guide: "oru desktop guide",
    },
  } as const;
}

export function launchTool(name: Tool, args: string[], env: NodeJS.ProcessEnv) {
  const tool = tools(env)[name];
  if (tool.mode === "unavailable")
    throw new Error(
      name === "desktop"
        ? "Desktop automation requires a local checkout. The runner has no isolated desktop."
        : "The runner did not provide a managed browser. Request a browser in orumai:session.",
    );
  if (tool.mode === "managed") {
    if (args[0] === "--session") {
      const session = args[1];
      const sessions = tool.sessions ?? [];
      if (!session || !sessions.includes(session))
        throw new Error(
          "Unknown managed browser session. Available sessions: " +
            (sessions.join(", ") || "default only"),
        );
      return {
        cmd: [
          env["ORUMAI_SESSION_BROWSER_" + session.toUpperCase()]!,
          ...args.slice(2),
        ],
        env,
      };
    }
    // Forward even batch input to the existing bridge. Never open a second browser.
    return { cmd: [managedBrowser(env)!, ...args], env };
  }

  const path = toolExecutable(
    tool.package,
    fileURLToPath(new URL("../", import.meta.url)),
  );
  const session =
    "oru-" +
    createHash("sha256").update(process.cwd()).digest("hex").slice(0, 12);
  const defaults =
    name === "browser"
      ? {
          AGENT_BROWSER_SESSION: session,
          AGENT_BROWSER_CONTENT_BOUNDARIES: "1",
          AGENT_BROWSER_NO_VERSION_CHECK: "1",
        }
      : { AGENT_DESKTOP_SESSION: session };
  return {
    cmd: [...(process.platform === "win32" ? ["node"] : []), path, ...args],
    env: { ...defaults, ...env },
  };
}
