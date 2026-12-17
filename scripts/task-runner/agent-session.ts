import { join } from "node:path";
import { withManagedBrowsers } from "./managed-browser.ts";
import { sandboxProfile } from "./sandbox.ts";
import { withProjectSession } from "./session.ts";

export type AgentSession = {
  env: Record<string, string>;
  sandbox: string[];
  signal: AbortSignal;
  fixtureLogin: boolean;
  browsers: { name: string | undefined; socket: string }[];
};

export function withAgentSession<T>(
  options: Parameters<typeof withProjectSession>[0] & {
    source: string;
    agentSandbox: (readOnly: string[]) => string[];
    legacyLogin?: (
      declared: string | undefined,
    ) => Promise<{ email: string; password: string } | undefined>;
  },
  use: (session: AgentSession) => Promise<T>,
) {
  const { run, source, agentSandbox } = options;
  return withProjectSession(
    { ...options, env: { ...options.env, ORUMAI_NAMED_BROWSERS: "1" } },
    async (session, signal) => {
      const directory = join(run, "session");
      const env = { ...session.env, ORUMAI_SESSION_DIR: directory };
      const requests =
        session.browsers ?? (session.browser ? [session.browser] : []);
      const local =
        session.browser &&
        URL.parse(session.browser.url)?.origin ===
          session.env?.ORUMAI_SESSION_URL;
      const login =
        local &&
        !session.browsers &&
        session.browser?.fixtureLogin === undefined
          ? await options.legacyLogin?.(session.env?.ORUMAI_SESSION_ENV_FILE)
          : undefined;
      return withManagedBrowsers(
        {
          source,
          logPath: join(run, "session.log"),
          requests: login ? [{ ...session.browser!, login }] : requests,
          signal,
        },
        (bridges, active) => {
          const sandbox = agentSandbox([directory, ...bridges.directories]);
          if (bridges.sockets.length) {
            const sockets = bridges.sockets
              .map((socket) => JSON.stringify(socket) + '="allow"')
              .join(",");
            sandbox.push(
              "-c",
              `permissions.${sandboxProfile}.network.unix_sockets={${sockets}}`,
            );
          }
          return use({
            env: { ...env, ...bridges.env },
            sandbox,
            signal: active,
            fixtureLogin: !!local && session.browser?.fixtureLogin === true,
            browsers: bridges.sockets.map((socket, index) => ({
              name: session.browsers?.[index]?.name,
              socket,
            })),
          });
        },
      );
    },
  );
}
