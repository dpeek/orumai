import * as Cloudflare from "@alchemy.run/cloudflare";
import * as dns from "@distilled.cloud/cloudflare/dns";
import { taskRunnerMcpPath } from "./packages/core/src/cli-auth.ts";
import { defaultServerUrl, workspacePath } from "./packages/core/src/index.ts";
import * as Alchemy from "alchemy";
import { adopt } from "alchemy/AdoptPolicy";
import * as Output from "alchemy/Output";
import { Config, Effect, Layer, Option, Redacted, Stream } from "effect";
import {
  forgotPasswordPage,
  resetPasswordPage,
} from "./apps/web/src/password-recovery-contract.ts";
import type { TasksReplica } from "./apps/web/src/server/tasks-sync-object.ts";
import type { SavedLinks } from "./apps/web/src/server/links-sync-object.ts";
import type { FilesIndexReplica } from "./apps/web/src/server/files-sync-object.ts";
import type { InboxUpdates } from "./apps/web/src/server/cloudflare-worker.ts";
import { mailDomains } from "./apps/web/src/mail-settings-contract.ts";
import { acceptInvitationPage } from "./apps/web/src/account-invitation-contract.ts";
import { connectionPages } from "./apps/web/src/connection-routes.ts";
import { provisionOwner } from "./apps/web/src/server/provision-owner.ts";

const Database = Cloudflare.D1.Database("Database", {
  migrations: "./apps/web/drizzle",
});

const FileUploads = Cloudflare.R2.Bucket("FileUploads", {
  publicAccess: false,
});

const VaultFiles = Cloudflare.R2.Bucket("VaultFiles", { publicAccess: false });

const InboxMessages = Cloudflare.R2.Bucket("InboxMessages", {
  publicAccess: false,
});

const SentMessages = Cloudflare.R2.Bucket("SentMessages", {
  publicAccess: false,
});

const ProfilePhotos = Cloudflare.R2.Bucket("ProfilePhotos", {
  publicAccess: false,
});

const [primaryMailDomain, orumaiMailDomain, winterpeekMailDomain] = mailDomains;
const inboxSenderAddress = `mail@${primaryMailDomain}`;
const productionDomain = new URL(defaultServerUrl).hostname;

const resolveZoneId = (hostname: string) =>
  Effect.gen(function* () {
    const { accountId } = yield* Cloudflare.CloudflareEnvironment.current;
    return yield* Cloudflare.Zone.resolveZoneId({
      accountId,
      zone: hostname,
      hostname,
    });
  });

const resolveSendingZone = Alchemy.Action(
  "ResolveSendingZone",
  Effect.fn(function* ({ hostname }: { hostname: string }) {
    return { zoneId: yield* resolveZoneId(hostname) };
  }),
);

const removeWinterpeekNullMx = Alchemy.Action(
  "RemoveWinterpeekNullMx",
  Effect.fn(function* (_input: { ownerReady: boolean; workerName: string }) {
    const zoneId = yield* resolveZoneId(winterpeekMailDomain);
    yield* dns.listRecords
      .items({
        zoneId,
        name: { exact: winterpeekMailDomain },
        type: "MX",
      })
      .pipe(
        Stream.runForEach((record) =>
          record.type === "MX" &&
          record.priority === 0 &&
          record.content === "."
            ? dns
                .deleteRecord({ zoneId, dnsRecordId: record.id })
                .pipe(Effect.asVoid)
            : Effect.void,
        ),
      );
    return { zoneId };
  }),
);

// Feed URLs can contain private paths. Cloudflare records outbound URLs in
// fetch spans, so downloads run behind a service binding without tracing.
const CalendarFeeds = Cloudflare.Worker(
  "CalendarFeeds",
  Effect.gen(function* () {
    const stage = yield* Alchemy.Stage;
    return {
      ...(stage === "production" ? { name: "orumai-calendar-feeds" } : {}),
      main: "./apps/web/src/server/calendar-feed-worker.ts",
      compatibility: {
        date: "2026-11-01",
        flags: ["global_fetch_strictly_public"],
      },
      workersDev: { enabled: false, previewsEnabled: false },
      observability: {
        enabled: false,
        logs: { enabled: false, invocationLogs: false },
        traces: { enabled: false },
      },
    };
  }),
);

export const Web = Cloudflare.Worker(
  "Web",
  Effect.gen(function* () {
    const { dev } = yield* Alchemy.AlchemyContext;
    const production = (yield* Alchemy.Stage) === "production" && !dev;
    const snapshot =
      dev &&
      (yield* Config.Boolean("ONEAPP_DEV_SNAPSHOT").pipe(
        Config.withDefault(false),
      ));
    const hostname = production
      ? productionDomain
      : yield* Config.option(Config.String("APP_DOMAIN")).pipe(
          Config.map(Option.getOrUndefined),
        );
    const externalAuthSecrets = yield* Config.Boolean(
      "ONEAPP_EXTERNAL_AUTH_SECRETS",
    ).pipe(Config.withDefault(false));
    const replicaProbeKey = yield* Config.option(
      Config.Redacted("ORUMAI_REPLICA_PROBE_KEY"),
    );
    const accountEmailDomain = production ? orumaiMailDomain : hostname;
    const accountEmailZone = production
      ? (yield* resolveSendingZone("ResolveAccountSendingZone", {
          hostname: orumaiMailDomain,
        })).zoneId
      : yield* Config.option(Config.String("ACCOUNT_EMAIL_ZONE_ID")).pipe(
          Config.map(Option.getOrUndefined),
        );
    const accountSender =
      accountEmailDomain &&
      `${production ? "team" : "accounts"}@${accountEmailDomain}`;
    const accountSending =
      accountEmailDomain && accountEmailZone
        ? yield* Cloudflare.Email.SendingSubdomain("AccountEmailDomain", {
            zoneId: accountEmailZone,
            name: accountEmailDomain,
            previewEnabled: false,
          })
        : undefined;
    const inboxSending =
      production && accountSending
        ? yield* Effect.forEach(mailDomains, (domain) =>
            Effect.gen(function* () {
              if (domain === orumaiMailDomain) return accountSending;
              const primary = domain === primaryMailDomain;
              const { zoneId } = yield* resolveSendingZone(
                primary
                  ? "ResolveInboxSendingZone"
                  : `ResolveInboxSendingZone-${domain}`,
                { hostname: domain },
              );
              const sending = Cloudflare.Email.SendingSubdomain(
                primary ? "InboxSendingDomain" : `InboxSendingDomain-${domain}`,
                { zoneId, name: domain, previewEnabled: false },
              );
              return yield* primary ? sending : sending.pipe(adopt());
            }),
          )
        : undefined;
    const activeInboxDomains = inboxSending?.reduce<Output.Output<string[]>>(
      (domains, { name, enabled }) =>
        Output.all(domains, name, enabled).pipe(
          Output.map(([activeDomains, domain, active]) =>
            active ? [...activeDomains, domain] : activeDomains,
          ),
        ),
      Output.literal<string[]>([]),
    );
    const assetRouting = {
      notFoundHandling: "none" as const,
      runWorkerFirst: [
        workspacePath,
        `${workspacePath}/*`,
        "/api",
        "/api/*",
        "/identity/*",
        "/icons/*",
        "/notifications/*",
        "/sso-connector.html",
        "/mcp",
        taskRunnerMcpPath,
        "/oauth/mcp/*",
        "/.well-known/*",
        ...connectionPages,
        forgotPasswordPage,
        resetPasswordPage,
        acceptInvitationPage,
      ],
    };
    return {
      ...(production ? { name: "orumai" } : {}),
      ...(dev
        ? {
            vite: {
              rootDir: "./apps/web",
              main: "./src/server/cloudflare-worker.ts",
            },
          }
        : { main: "./apps/web/src/server/cloudflare-worker.ts" }),
      dev: {
        strictPort: true,
        port: yield* Config.Number("ONEAPP_DEV_PORT").pipe(
          Config.withDefault(1337),
        ),
      },
      assets: dev
        ? assetRouting
        : { ...assetRouting, directory: "./apps/web/dist" },
      compatibility: {
        date: "2026-11-01",
        flags: ["global_fetch_strictly_public"],
      },
      domain: hostname,
      workersDev: { enabled: hostname === undefined, previewsEnabled: false },
      observability: {
        enabled: true,
        headSamplingRate: 1,
        redactQueryString: true,
        logs: {
          enabled: true,
          invocationLogs: true,
          headSamplingRate: 1,
          persist: true,
        },
        traces: { enabled: true, headSamplingRate: 1, persist: true },
        issues: { enabled: true },
      },
      crons: snapshot ? [] : ["* * * * *"],
      env: {
        DB: Database,
        ...(dev ? {} : { CALENDAR_FEEDS: CalendarFeeds }),
        RELEASE_SHA: Config.String("ORUMAI_RELEASE_SHA").pipe(
          Config.withDefault(""),
        ),
        ...(Option.isSome(replicaProbeKey)
          ? { REPLICA_PROBE_KEY: replicaProbeKey.value }
          : {}),
        VERSION_METADATA: Cloudflare.Workers.VersionMetadata(),
        PUSH_PUBLIC_KEY: Config.String("PUSH_PUBLIC_KEY").pipe(
          Config.withDefault(""),
        ),
        PUSH_PRIVATE_KEY: Config.Redacted("PUSH_PRIVATE_KEY").pipe(
          Config.withDefault(Redacted.make("")),
        ),
        PUSH_SUBJECT: Config.String("PUSH_SUBJECT").pipe(
          Config.withDefault(""),
        ),
        FILE_UPLOADS: FileUploads,
        VAULT_FILES: VaultFiles,
        INBOX_MESSAGES: InboxMessages,
        SENT_MESSAGES: SentMessages,
        PROFILE_PHOTOS: ProfilePhotos,
        SAVED_LINKS: Cloudflare.DurableObject<SavedLinks>("SavedLinks", {
          storage: "sqlite",
        }),
        FILES_INDEX: Cloudflare.DurableObject<FilesIndexReplica>(
          "FilesIndexReplica",
          {
            storage: "sqlite",
          },
        ),
        TASKS_REPLICA: Cloudflare.DurableObject<TasksReplica>("TasksReplica", {
          storage: "sqlite",
        }),
        INBOX_UPDATES: Cloudflare.DurableObject<InboxUpdates>("InboxUpdates"),
        APP_ORIGIN: Cloudflare.Worker.URL,
        BITWARDEN_ICON_LIMIT: Cloudflare.RateLimit("BitwardenIconLimit", {
          namespaceId: 1004,
          simple: { limit: 300, period: 60 },
        }),
        ...(externalAuthSecrets
          ? {}
          : {
              AUTH_SECRET: Config.Redacted("AUTH_SECRET"),
              MCP_OAUTH_SECRET: Config.Redacted("MCP_OAUTH_SECRET"),
            }),
        AUTH_LIMIT: Cloudflare.RateLimit("AuthLimit", {
          namespaceId: 1001,
          simple: { limit: 10, period: 60 },
        }),
        ACCOUNT_EMAIL_LIMIT: Cloudflare.RateLimit("AccountEmailLimit", {
          namespaceId: 1003,
          simple: { limit: 3, period: 60 },
        }),
        ...(accountSending && accountSender
          ? {
              EMAIL_FROM: accountSending.enabled.pipe(
                Output.map((enabled) => (enabled ? accountSender : "")),
              ),
              ACCOUNT_EMAIL: Cloudflare.Email.SendEmail("AccountEmail", {
                allowedSenderAddresses: [accountSender],
              }),
            }
          : {}),
        ...(activeInboxDomains
          ? {
              INBOX_SENDING_DOMAINS: activeInboxDomains,
              INBOX_EMAIL_FROM: activeInboxDomains.pipe(
                Output.map((domains): string =>
                  domains.includes(primaryMailDomain) ? inboxSenderAddress : "",
                ),
              ),
              INBOX_SEND: Cloudflare.Email.SendEmail("InboxSend"),
              INBOX_SEND_LIMIT: Cloudflare.RateLimit("InboxSendLimit", {
                namespaceId: 1005,
                simple: { limit: 10, period: 60 },
              }),
            }
          : {}),
        CLI_LOGIN_LIMIT: Cloudflare.RateLimit("CliLoginLimit", {
          namespaceId: 1002,
          simple: { limit: 30, period: 60 },
        }),
      },
    };
  }),
);

export type WorkerEnv = Omit<
  Cloudflare.InferEnv<typeof Web>,
  "AUTH_SECRET" | "MCP_OAUTH_SECRET" | "REPLICA_PROBE_KEY"
> & {
  AUTH_SECRET: string;
  MCP_OAUTH_SECRET: string;
  REPLICA_PROBE_KEY?: string;
};

export default Alchemy.Stack(
  // Keep existing stages associated with their provisioned resources.
  "OneApp",
  {
    providers: Cloudflare.providers(),
    state: Layer.unwrap(
      Effect.map(Alchemy.AlchemyContext, ({ dev }) =>
        dev ? Alchemy.localState() : Cloudflare.state(),
      ),
    ),
  },
  Effect.gen(function* () {
    const { dev } = yield* Alchemy.AlchemyContext;
    const production = (yield* Alchemy.Stage) === "production" && !dev;
    const database = yield* Database;
    const owner = yield* provisionOwner(database)({
      databaseId: database.databaseId,
    });
    const worker = yield* Web;
    if (production) {
      const winterpeek = yield* removeWinterpeekNullMx({
        ownerReady: owner.ready,
        workerName: worker.workerName,
      });
      for (const [id, domain] of [
        ["Dpeek", owner.ready.pipe(Output.map(() => primaryMailDomain))],
        ["Orumai", owner.ready.pipe(Output.map(() => orumaiMailDomain))],
        ["Winterpeek", winterpeek.zoneId],
      ] as const) {
        // Wait for D1 before enabling ingress. Routing also provisions the
        // apex MX records on Cloudflare DNS.
        const routing = yield* Cloudflare.Email.Routing(`${id}EmailRouting`, {
          zone: domain,
        }).pipe(Alchemy.RemovalPolicy.retain());
        yield* Cloudflare.Email.CatchAll(`${id}EmailCatchAll`, {
          zone: routing.zoneId,
          actions: [{ type: "worker", value: [worker.workerName] }],
        });
      }
    }
    return { url: worker.url };
  }),
);
