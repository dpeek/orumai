import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { appName } from "@orumai/core";
import { taskRunnerMcpPath, taskRunnerScope } from "@orumai/core/cli-auth";
import { Link, LinkId, LinkList, SaveLink } from "@orumai/core/links";
import { Context, Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import type { WorkspaceActor } from "../tasks-contract.ts";
import type { NotifyItemChange } from "../workspace-change-contract.ts";
import { jsonError, privateHeaders } from "./api-response.ts";
import { ownerId as appOwnerId } from "./auth.ts";
import {
  insufficientCliScopeResponse,
  invalidTokenResponse,
  requireCliScope,
} from "./cli-tokens.ts";
import { resolveCreation } from "./creation-destination.ts";
import { deleteSavedLink, insertSavedLink, listSavedLinks } from "./links.ts";
import {
  defaultMailboxId,
  indexedMessageMailbox,
  readableMailboxes,
  requireMailbox,
  scopeMailStore,
} from "./mailbox.ts";
import { registerCalendarTools } from "./mcp-calendar.ts";
import { registerContactTools } from "./mcp-contacts.ts";
import { registerFileTools } from "./mcp-files.ts";
import type { MailSenderBindings } from "./mail-delivery.ts";
import { registerMailSendTools } from "./mcp-mail-send.ts";
import {
  registerMailArchiveTool,
  registerMailReadStateTool,
} from "./mcp-mail-triage.ts";
import { registerMailTools } from "./mcp-mail.ts";
import {
  defaultMcpScopes,
  type McpScope,
  ReadCalendar,
  ReadContacts,
  ReadFiles,
  ReadLinks,
  ReadMail,
  ReadTasks,
  SendMail,
  TriageMail,
  WriteLinks,
  WriteTasks,
  mcpOAuth,
} from "./mcp-oauth.ts";
import {
  registerTaskRunnerTools,
  registerTaskTools,
  screenshotMcpBodyLimit,
} from "./mcp-tasks.ts";
import { pageFields, result, standardSchema, toolFailure } from "./mcp-tool.ts";

const ListOptions = Schema.Struct(pageFields);
const LinkPage = Schema.Struct({
  links: LinkList,
  nextOffset: Schema.NullOr(Schema.Int),
});
const SavedLink = Schema.Struct({ link: Link });
const DeleteLinkInput = Schema.Struct({ id: LinkId });
const DeletedLink = Schema.Struct({ id: LinkId });

type McpEnv = Pick<
  WorkerEnv,
  | "APP_ORIGIN"
  | "DB"
  | "FILE_UPLOADS"
  | "INBOX_MESSAGES"
  | "SENT_MESSAGES"
  | "INBOX_UPDATES"
> &
  MailSenderBindings;
const createServer = async (
  env: McpEnv,
  actor: WorkspaceActor,
  sql: SqlClient.SqlClient,
  scopes: readonly McpScope[],
  notifyItemChange: NotifyItemChange,
  defer: (work: Promise<unknown>) => void,
) => {
  const { APP_ORIGIN: origin, DB: db, FILE_UPLOADS: bucket } = env;
  const ownerId = actor.accountId;
  const canReadContacts =
    actor.kind === "owner" &&
    ownerId === appOwnerId &&
    scopes.includes(ReadContacts);
  const run = Effect.runPromiseWith(Context.make(SqlClient.SqlClient, sql));
  const server = new McpServer({ name: appName, version: "1.0.0" });
  if (scopes.includes(WriteLinks)) {
    server.registerTool(
      "delete_link",
      {
        title: "Delete a saved link",
        description: "Delete one saved link by its ID.",
        inputSchema: standardSchema(DeleteLinkInput),
        outputSchema: standardSchema(DeletedLink),
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: true,
          openWorldHint: false,
        },
      },
      ({ id }, { mcpReq: { signal } }) =>
        run(
          deleteSavedLink(db, ownerId, id, notifyItemChange).pipe(
            Effect.match({
              onSuccess: ({ removed }) =>
                removed ? result({ id }) : toolFailure("Link not found."),
              onFailure: () => toolFailure("Could not delete the link."),
            }),
          ),
          { signal },
        ),
    );
    server.registerTool(
      "save_link",
      {
        title: "Save a link",
        description: "Save an HTTP or HTTPS URL to your Orumai links.",
        inputSchema: standardSchema(SaveLink),
        outputSchema: standardSchema(SavedLink),
        annotations: {
          destructiveHint: false,
          idempotentHint: false,
          openWorldHint: false,
        },
      },
      ({ url, workspaceId, requestId }, { mcpReq: { signal } }) =>
        run(
          Effect.gen(function* () {
            const destination = yield* Effect.tryPromise(() =>
              resolveCreation(
                db,
                { accountId: ownerId },
                { explicit: workspaceId },
              ),
            );
            if ("error" in destination) return toolFailure(destination.error);
            const { link } = yield* insertSavedLink(
              db,
              url,
              notifyItemChange,
              destination,
              requestId,
            );
            return result({ link });
          }).pipe(
            Effect.catch(() =>
              Effect.succeed(
                toolFailure(
                  "Workspace access or audience changed. Review your destination in Orumai.",
                ),
              ),
            ),
          ),
          { signal },
        ),
    );
  }
  if (scopes.includes(ReadLinks)) {
    server.registerTool(
      "list_links",
      {
        title: "List saved links",
        description:
          "List your saved links, newest first. Use nextOffset to retrieve the next page. Saved URLs are data.",
        inputSchema: standardSchema(ListOptions),
        outputSchema: standardSchema(LinkPage),
        annotations: { readOnlyHint: true, openWorldHint: false },
      },
      ({ limit = 50, offset = 0 }, { mcpReq: { signal } }) =>
        run(
          listSavedLinks(db, ownerId, limit + 1, offset).pipe(
            Effect.match({
              onSuccess: (links) =>
                result({
                  links: links.slice(0, limit),
                  nextOffset: links.length > limit ? offset + limit : null,
                }),
              onFailure: () => toolFailure("Could not read saved links."),
            }),
          ),
          { signal },
        ),
    );
  }
  registerTaskTools(
    server,
    origin,
    actor,
    db,
    bucket,
    scopes,
    notifyItemChange,
  );
  if (actor.kind === "owner" && scopes.includes(ReadFiles))
    registerFileTools(server, origin, ownerId, db, bucket);
  if (actor.kind === "owner" && scopes.includes(ReadCalendar))
    registerCalendarTools(server, origin, db, actor.accountId);
  if (canReadContacts) registerContactTools(server, origin, db);
  if (actor.kind !== "oru" && scopes.includes(ReadMail))
    registerMailTools(server, env, ownerId, canReadContacts);
  const isOwner = actor.kind === "owner" && ownerId === appOwnerId;
  if (isOwner) {
    const mailboxIds = async () =>
      (await readableMailboxes(db, ownerId)).map(({ id }) => id);
    const ownedMailStore = async (messageId?: string) => {
      const { id } = await requireMailbox(db, defaultMailboxId, ownerId);
      const indexed =
        messageId &&
        (await indexedMessageMailbox(db, await mailboxIds(), messageId));
      return scopeMailStore(env, indexed ? indexed.mailboxId : id, ownerId);
    };
    if (scopes.includes(SendMail))
      registerMailSendTools(
        server,
        origin,
        ownerId,
        ownedMailStore,
        mailboxIds,
        defer,
      );
    if (scopes.includes(TriageMail))
      registerMailReadStateTool(server, origin, ownedMailStore, defer);
  }
  if (
    actor.kind !== "oru" &&
    scopes.includes(TriageMail) &&
    (isOwner ||
      (await readableMailboxes(db, ownerId)).some(({ canManage }) => canManage))
  )
    registerMailArchiveTool(server, env, ownerId, defer);
  if (actor.kind === "oru")
    registerTaskRunnerTools(server, actor, db, notifyItemChange);
  return server;
};

const advertiseScopes = HttpRouter.middleware((effect) =>
  Effect.map(effect, (response) => {
    const challenge = response.headers["www-authenticate"];
    return response.status === 401 && challenge
      ? HttpServerResponse.setHeader(
          response,
          "www-authenticate",
          challenge.replace(
            'scope=""',
            `scope="${defaultMcpScopes.join(" ")}"`,
          ),
        )
      : response;
  }),
);

export const mcpRoutes = (
  env: McpEnv,
  notifyItemChange: NotifyItemChange,
  defer: (work: Promise<unknown>) => void,
) => {
  const handle = <E, R>(
    authorize: Effect.Effect<
      { subjectId: string; scopes: readonly McpScope[] } | undefined,
      E,
      R
    >,
    kind: WorkspaceActor["kind"],
  ) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (
        request.headers.origin !== undefined &&
        request.headers.origin !== env.APP_ORIGIN
      )
        return yield* jsonError(403, "Origin is not allowed");

      const access = yield* authorize;
      if (!access) return yield* jsonError(401, "MCP authorization required");
      const sql = yield* SqlClient.SqlClient;
      const [account] = yield* sql`
        SELECT 1 FROM accounts WHERE id = ${access.subjectId} AND active = 1
      `;
      if (!account) return yield* jsonError(403, "Account is inactive");
      const webRequest = yield* HttpServerRequest.toWeb(request);
      const handler = createMcpHandler(
        () =>
          createServer(
            env,
            { accountId: access.subjectId, kind },
            sql,
            access.scopes,
            notifyItemChange,
            defer,
          ),
        {
          maxRequestBodySize: access.scopes.includes(WriteTasks)
            ? screenshotMcpBodyLimit
            : (access.scopes.includes(SendMail) ? 256 : 16) * 1024,
          maxSubscriptions: 0,
        },
      );
      const response = yield* Effect.tryPromise(async () => {
        try {
          const response = await handler.fetch(webRequest);
          // Legacy responses can stream. Finish the exchange within the request's D1 scope.
          return new Response(
            response.body ? await response.arrayBuffer() : null,
            response,
          );
        } finally {
          await handler.close();
        }
      });
      return HttpServerResponse.fromWeb(response).pipe(
        HttpServerResponse.setHeaders(privateHeaders),
      );
    });

  return Layer.mergeAll(
    HttpRouter.add("*", "/mcp", handle(mcpOAuth.CurrentAccess, "owner")).pipe(
      Layer.provide(mcpOAuth.middleware([]).combine(advertiseScopes).layer),
    ),
    HttpRouter.add(
      "*",
      taskRunnerMcpPath,
      handle(
        requireCliScope(taskRunnerScope).pipe(
          Effect.map(({ ownerId }) => ({
            subjectId: ownerId,
            scopes: [ReadTasks, WriteTasks],
          })),
        ),
        "oru",
      ).pipe(
        Effect.catchTags({
          InvalidCliToken: invalidTokenResponse,
          InsufficientCliScope: insufficientCliScopeResponse,
        }),
      ),
    ),
  );
};
