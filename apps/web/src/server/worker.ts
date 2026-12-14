import { calendarPath, isLegacyCalendarPath } from "../calendar-contract.ts";
import { deliverCalendarPush } from "./calendar-push.ts";
import { calendarRoutes } from "./calendar.ts";
import { refreshDueCalendarSubscriptions } from "./calendar-subscriptions.ts";
import { mailImportRoutes } from "./mail-import-api.ts";
import { pushRoutes } from "./push-api.ts";
import { deliverMailPush, type PushEnv } from "./push-delivery.ts";
import { removeSessionPush } from "./push-store.ts";
import {
  defaultMailboxId,
  ensureDefaultMailbox,
  findMailbox,
  indexedMessageMailbox,
  MailboxId,
  resolveMailRecipient,
  mailDatabase,
  mailboxBucket,
  scopeMailStore,
  mailboxIdentities,
  mailboxSetSql,
  readableMailboxes,
} from "./mailbox.ts";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import type {
  ForwardableEmailMessage,
  ReadableStream as CloudflareReadableStream,
} from "@cloudflare/workers-types";
import { isWorkspacePath } from "@orumai/core";
import { cliLoginPath, taskRunnerScope } from "@orumai/core/cli-auth";
import { EmailDelivery } from "@yielded/auth";
import { Source } from "@yielded/sync";
import { Cloudflare as SyncCloudflare } from "@yielded/sync-platform-cloudflare";
import { ProofDispatchScheduler } from "@yielded/auth/Proofs";
import { DateTime, Effect, Layer, Option, Redacted, Schema } from "effect";
import {
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { acceptInvitationPage } from "../account-invitation-contract.ts";
import { teamRoutes } from "./teams.ts";
import { projectChatQueued } from "../project-chat-contract.ts";
import { conversationAccounts, chatRoutes } from "./chat.ts";
import {
  chatChannelChanged,
  chatMembershipsChanged,
} from "../chat-contract.ts";
import { accountInvitationRoutes } from "./account-invitations.ts";
import { accountPath } from "../account-contract.ts";
import { connectionPages } from "../connection-routes.ts";
import { homeApi, HomeRequestSource } from "../home-contract.ts";
import { searchApi } from "../search-contract.ts";
import { searchResponse } from "./search.ts";
import {
  inboxApiPath,
  conversationsApiPath,
  inboxInvitationRequest,
  inboxSendPath,
  inboxSendersPath,
  MailMessageId,
  InboxMessageId,
  noiseSendersApiPath,
  readableMailboxesPath,
  ReadableMailboxes,
  trashApiPath,
  SentMessageId,
  trashBatchApiPath,
  TrashBatchId,
} from "../inbox-contract.ts";
import { mailboxParameter } from "../mail-settings-contract.ts";
import { mailSettingsRoutes } from "./mail-settings.ts";
import { webMailSenders, webSenderCapabilities } from "./mail-web-senders.ts";
import {
  linksChanged,
  mailboxAccessChanged,
  taskRunnerEventsPath,
  workspaceEventsPath,
  type NotifyItemChange,
  type WorkspaceChange,
} from "../workspace-change-contract.ts";
import {
  forgotPasswordPage,
  passwordResetPath,
  resetPasswordPage,
} from "../password-recovery-contract.ts";
import { cloudflareEmail, disabledEmail } from "./account-email.ts";
import { accountRoutes } from "./account.ts";
import { AppAuth, authHttp, ownerId, sessionCookieName } from "./auth.ts";
import { bitwardenDeviceRoutes } from "./bitwarden/devices.ts";
import type { RenderCompanyAvatar } from "./bitwarden/company-avatar-image.ts";
import { bitwardenIcon } from "./bitwarden/icons.ts";
import { bitwardenFetch, isBitwardenPath } from "./bitwarden/routes.ts";
import type { RasterizeSvg } from "./bitwarden/website-icon-svg.ts";
import { privateHeaders } from "./api-response.ts";
import { cliLoginRoutes } from "./cli-login.ts";
import { cliTokenRoutes, requireCliScope } from "./cli-tokens.ts";
import { authDependencies, databaseLayer } from "./database.ts";
import { emailChangeRoutes } from "./email-change.ts";
import { extensionAccessRoutes } from "./extension-access.ts";
import { extensionVaultRoutes } from "./vault/extension.ts";
import {
  inboxRoutes,
  inboxSubject,
  recoverIncomingMail,
  syncMailIndex,
} from "./inbox.ts";
import { inboxMessageKey, notifyInbox } from "./mail-delivery.ts";
import { collectMailTrash } from "./mail-trash.ts";
import { backfillMailBodies, readStoredMailText } from "./mail-body-index.ts";
import { indexMail, isMailingList } from "./mail-index.ts";
import { mailPeople } from "./mail-people.ts";
import { conversationMessageIds } from "./mail-reply.ts";
import { SavedLinksSource, linksSyncPath } from "../links-sync-contract.ts";
import { tasksChanged } from "../tasks-contract.ts";
import { TaskVersionSource } from "../tasks-sync-contract.ts";
import {
  deliverTasksReplica,
  retryTasksReplicas,
} from "./tasks-sync-delivery.ts";
import { FilesIndexSource, filesSyncPath } from "../files-sync-contract.ts";
import { replicaFormats, replicaObjectName } from "../replica-formats.ts";
import {
  replicaProbePath,
  verifyReplicaProbe,
} from "../replica-release-proof.ts";
import { probeReplica } from "./replica-release-probe.ts";
import { filesChanged } from "../files-contract.ts";
import { tagsChanged } from "../items-contract.ts";
import { notifySavedLinks } from "./links-outbox.ts";
import { deliverSavedLinks, retrySavedLinks } from "./links-sync-delivery.ts";
import { linksRoutes } from "./links.ts";
import { mcpRoutes } from "./mcp.ts";
import {
  mcpGrantRoutes,
  defaultMcpScopes,
  mcpOAuth,
  mcpOAuthLayer,
} from "./mcp-oauth.ts";
import { AccountPasswordPolicy } from "./password-policy.ts";
import { collectDeletedContacts, peopleRoutes } from "./people.ts";
import {
  passwordRecoveryRoutes,
  resetLinkRenderer,
} from "./password-recovery.ts";
import { collectFileObjects } from "./files-store.ts";
import { filesRoutes } from "./files.ts";
import { deliverFilesIndex, retryFilesIndexes } from "./files-sync-delivery.ts";
import { readHome } from "./home.ts";
import { tasksRoutes } from "./tasks.ts";
import { collectTaskAttachments } from "./task-attachments-store.ts";
import { collectAttachments } from "./vault/attachments.ts";
import { vaultAttachmentRoutes } from "./vault/web-attachments.ts";
import { vaultManagementRoutes } from "./vault/management.ts";
import { vaultItemRoutes } from "./vault/items.ts";
import { vaultSetupRoutes } from "./vault/setup.ts";
import {
  workspaceSessionHeaders,
  workspaceSocketName,
  runnerSocketTokenHeader,
} from "./workspace-events.ts";

const messageMailbox = async (
  env: WorkerEnv,
  ids: readonly string[],
  id: string,
) => {
  const indexed = await indexedMessageMailbox(env.DB, ids, id);
  if (indexed) return indexed.mailboxId;
  const bucket = Schema.is(SentMessageId)(id)
    ? env.SENT_MESSAGES
    : env.INBOX_MESSAGES;
  for (const mailboxId of ids) {
    if (await mailboxBucket(bucket, mailboxId).head(id)) return mailboxId;
  }
  return null;
};

const batchMailbox = async (
  env: WorkerEnv,
  ids: readonly string[],
  batchId: string,
) => {
  const indexed = await env.DB.prepare(
    `SELECT mailbox_id AS mailboxId FROM mail_index_messages
     WHERE mailbox_id IN ${mailboxSetSql(ids)} AND trash_batch = ? LIMIT 1`,
  )
    .bind(batchId)
    .first<{ mailboxId: string }>();
  return indexed?.mailboxId ?? null;
};

declare const FixedLengthStream: typeof import("@cloudflare/workers-types").FixedLengthStream;

class IncomingIndexError extends Error {}

const storeIncomingMail = async (
  env: Pick<WorkerEnv, "DB" | "INBOX_MESSAGES">,
  mailboxId: string,
  message: { from: string; to: string; headers: Pick<Headers, "get"> },
  raw: string | CloudflareReadableStream,
) => {
  const db = mailDatabase(env.DB, mailboxId);
  const bucket = mailboxBucket(env.INBOX_MESSAGES, mailboxId);
  const id = inboxMessageKey();
  const subject = inboxSubject(message.headers.get("subject"));
  const stored = await bucket.put(id, raw, {
    httpMetadata: { contentType: "message/rfc822" },
    customMetadata: {
      envelopeFrom: message.from,
      envelopeTo: message.to,
      subject,
      initialUnread: "1",
      notifyIncoming: "1",
    },
  });
  const bodyText = await readStoredMailText(bucket, "inbox", id).catch(
    () => undefined,
  );
  await indexMail(
    db,
    {
      id,
      folder: "inbox",
      timestamp: stored.uploaded.getTime(),
      subject,
      from: message.from,
      to: message.to,
      envelopeRecipient: message.to,
      unread: true,
      notifyIncoming: true,
      listMail: isMailingList(message.headers.get("list-id")),
      people: mailPeople(
        (name) => message.headers.get(name),
        message.from,
        message.to,
      ),
      messageIds: conversationMessageIds((name) => message.headers.get(name)),
      ...(bodyText === undefined ? {} : { bodyText }),
    },
    { reopensArchive: true },
  ).catch((cause) => {
    throw new IncomingIndexError("Could not index mail", { cause });
  });
};

export default {
  async email(
    message: Pick<
      ForwardableEmailMessage,
      "from" | "to" | "headers" | "raw" | "rawSize" | "setReject"
    >,
    env: Pick<WorkerEnv, "DB" | "INBOX_MESSAGES" | "INBOX_UPDATES"> & PushEnv,
    context?: { waitUntil(promise: Promise<unknown>): void },
  ) {
    const mailboxId = await resolveMailRecipient(env.DB, message.to);
    if (!mailboxId) {
      message.setReject("Unknown recipient");
      return;
    }

    const raw = message.raw.pipeThrough(new FixedLengthStream(message.rawSize));
    await storeIncomingMail(env, mailboxId, message, raw).catch((error) => {
      if (error instanceof IncomingIndexError)
        console.warn("Could not index incoming email");
      else throw error;
    });
    const db = mailDatabase(env.DB, mailboxId);
    const notify = Promise.all([
      notifyInbox({ ...env, DB: db }),
      deliverMailPush(env).catch(() =>
        console.warn("Could not process mail push outbox"),
      ),
    ]);
    if (context) context.waitUntil(notify);
    else await notify;
  },
  async scheduled(event: { scheduledTime?: number }, env: WorkerEnv) {
    await Promise.all([
      deliverMailPush(env),
      retryFilesIndexes(env).catch(() =>
        console.warn("Could not retry Files index changes"),
      ),
      retryTasksReplicas(env).catch(() =>
        console.warn("Could not retry Tasks replica changes"),
      ),
      retrySavedLinks(env).catch(() =>
        console.warn("Could not retry saved link changes"),
      ),
      deliverCalendarPush(env).catch(() =>
        console.warn("Could not process calendar push outbox"),
      ),
      refreshDueCalendarSubscriptions(env).catch(() =>
        console.warn("Could not refresh calendar subscriptions"),
      ),
    ]);
    // Retry push and recover recent arrivals every minute; retain the existing
    // 15-minute maintenance cadence for full scans and garbage collection.
    const maintenance =
      event.scheduledTime === undefined ||
      Math.floor(event.scheduledTime / 60_000) % 15 === 0;
    await ensureDefaultMailbox(env.DB, env.INBOX_EMAIL_FROM);
    if (maintenance)
      await Promise.all([
        collectAttachments(env.DB, env.VAULT_FILES),
        collectDeletedContacts(env),
        collectFileObjects(env.DB, env.FILE_UPLOADS).catch(() =>
          console.warn("Could not collect file objects"),
        ),
        collectTaskAttachments(env.DB, env.FILE_UPLOADS).catch(() =>
          console.warn("Could not collect task screenshots"),
        ),
      ]);
    const { results } = await env.DB.prepare("SELECT id FROM mailboxes").all<{
      id: string;
    }>();
    for (const { id } of results) {
      const store = { ...scopeMailStore(env, id), mailboxAddresses: [] };
      await recoverIncomingMail(store);
      if (maintenance) {
        await collectMailTrash(store);
        await syncMailIndex(store, true);
      }
      await backfillMailBodies(store).catch(() =>
        console.warn("Could not backfill some mail bodies"),
      );
    }
    await deliverMailPush(env);
  },
  async fetch(
    request: Request,
    env: WorkerEnv & {
      ASSETS?: { fetch(request: Request): Promise<Response> };
    },
    context?: { waitUntil(promise: Promise<unknown>): void },
    rasterizeSvg?: RasterizeSvg,
    renderCompanyAvatar?: RenderCompanyAvatar,
  ): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    if (
      (request.method === "GET" || request.method === "HEAD") &&
      isLegacyCalendarPath(path)
    )
      return Response.redirect(new URL(calendarPath, url), 308);
    const defer = (work: Promise<unknown>) => {
      if (context) context.waitUntil(work);
      else void work;
    };
    const publishChange = async (account: string, change: WorkspaceChange) => {
      if (!env.INBOX_UPDATES) return;
      try {
        await env.INBOX_UPDATES.getByName(workspaceSocketName(account)).publish(
          change,
          account,
        );
      } catch {
        console.warn("Could not publish workspace change");
      }
    };
    const notifyItemChange: NotifyItemChange = (account, change) => {
      defer(publishChange(account, change));
      if (change === linksChanged) defer(deliverSavedLinks(env, account));
      if (change === filesChanged || change === tagsChanged)
        defer(deliverFilesIndex(env, account));
      if (change === tasksChanged || change === tagsChanged)
        defer(deliverTasksReplica(env, account));
    };
    const notifyLinks = (account: string) =>
      notifyItemChange(account, linksChanged);
    const notifyMemberships = (account: string) =>
      defer(publishChange(account, chatMembershipsChanged));
    const notifyConversation = (conversationId: string) => {
      if (!env.INBOX_UPDATES) return;
      defer(
        conversationAccounts(env.DB, conversationId)
          .then((accounts) =>
            Promise.all(
              accounts.map((account) =>
                publishChange(account, chatChannelChanged(conversationId)),
              ),
            ),
          )
          .catch(() => console.warn("Could not publish chat change")),
      );
    };
    if (path.startsWith("/icons/"))
      return bitwardenIcon(
        request,
        url,
        env,
        defer,
        rasterizeSvg,
        renderCompanyAvatar,
      );
    const recoveryPage =
      path === forgotPasswordPage ||
      path === resetPasswordPage ||
      path === acceptInvitationPage;
    const connectionPage = connectionPages.includes(path);
    if (
      (isWorkspacePath(path) || recoveryPage || connectionPage) &&
      env.ASSETS
    ) {
      const method = request.method;
      if (method !== "GET" && method !== "HEAD")
        return new Response(null, {
          status: 405,
          headers: { allow: "GET, HEAD" },
        });
      const page = await env.ASSETS.fetch(
        new Request(new URL(connectionPage ? "/connect" : "/workspace", url), {
          method,
        }),
      );
      if (connectionPage) {
        const headers = new Headers(page.headers);
        headers.set("cache-control", "no-store");
        headers.set("referrer-policy", "no-referrer");
        headers.set("x-frame-options", "DENY");
        return new Response(page.body, { status: page.status, headers });
      }
      if (!recoveryPage) return page;
      const headers = new Headers(page.headers);
      headers.set(
        "cache-control",
        EmailDelivery.linkLandingHeaders["Cache-Control"],
      );
      headers.set(
        "referrer-policy",
        EmailDelivery.linkLandingHeaders["Referrer-Policy"],
      );
      headers.set(
        "content-security-policy",
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      );
      return new Response(page.body, { status: page.status, headers });
    }
    const signingIn = path === "/api/auth/signIn" && request.method === "POST";
    const accountMutation =
      path.startsWith(accountPath + "/") && request.method === "POST";
    const oauthRequest =
      (path === mcpOAuth.paths.authorize &&
        url.searchParams.has("response_type")) ||
      ([mcpOAuth.paths.token, mcpOAuth.paths.revoke].some(
        (route) => route === path,
      ) &&
        request.method === "POST");
    if (signingIn || oauthRequest || accountMutation) {
      const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
      const key = signingIn
        ? ip
        : accountMutation
          ? `account:${ip}`
          : `mcp-oauth:${ip}`;
      if (!(await env.AUTH_LIMIT.limit({ key })).success) {
        return Response.json(
          {
            error: signingIn
              ? "Too many sign-in attempts"
              : accountMutation
                ? "Too many attempts. Try again shortly."
                : "Too many OAuth requests",
          },
          {
            status: 429,
            headers: { "cache-control": "no-store", "retry-after": "10" },
          },
        );
      }
    }
    if (
      request.method === "POST" &&
      (path === cliLoginPath ||
        (path.startsWith(cliLoginPath + "/") && path.endsWith("/poll")))
    ) {
      const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
      const action = path === cliLoginPath ? "start" : "poll";
      if (
        !(await env.CLI_LOGIN_LIMIT.limit({ key: `${action}:${ip}` })).success
      ) {
        return Response.json(
          { error: "Too many CLI login requests" },
          {
            status: 429,
            headers: { "cache-control": "no-store", "retry-after": "10" },
          },
        );
      }
    }

    const http = authHttp(env.APP_ORIGIN);
    const database = databaseLayer(env.DB);
    const emailTransport =
      env.ACCOUNT_EMAIL && env.EMAIL_FROM
        ? cloudflareEmail(env.ACCOUNT_EMAIL, env.EMAIL_FROM)
        : disabledEmail;
    // Verification dispatch is inline and request-local. Report acceptance only
    // when the provider received the message for this request.
    let emailAccepted = false;
    const emailDelivery: EmailDelivery.EmailDelivery["Service"] = {
      send: (message) =>
        emailTransport.send(message).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              emailAccepted = true;
            }),
          ),
        ),
    };
    const secret = Redacted.make(env.AUTH_SECRET);
    const dependencies = authDependencies(
      database,
      secret,
      AccountPasswordPolicy,
      emailDelivery,
      path === passwordResetPath && context
        ? Layer.succeed(ProofDispatchScheduler, {
            schedule: (work) =>
              Effect.sync(() => {
                context.waitUntil(Effect.runPromise(work));
              }),
          })
        : undefined,
    );
    const verifyBrowserSession = () => {
      const cookie =
        HttpServerRequest.fromWeb(request).cookies[sessionCookieName];
      if (cookie === undefined) return Promise.resolve(null);
      return Effect.runPromise(
        Effect.flatMap(AppAuth, (auth) =>
          auth.verifySession(Redacted.make(cookie)),
        ).pipe(
          Effect.catchTag("SessionInvalid", () => Effect.succeed(null)),
          Effect.provide(AppAuth.layer.pipe(Layer.provide(dependencies))),
        ),
      );
    };
    const serveReplica = async <S extends Source.Spec>(
      contract: Source.Definition<S>,
      objectForAccount: (
        id: string,
      ) =>
        | Pick<
            ReturnType<WorkerEnv["SAVED_LINKS"]["getByName"]>,
            "project" | "fetch"
          >
        | undefined,
    ) => {
      const reject = (status: number) =>
        new Response(null, { status, headers: privateHeaders });
      try {
        const address = await Effect.runPromise(
          Source.matchPath(contract, path).pipe(
            Effect.catchTag("ProtocolError", () =>
              Effect.succeed(Option.none()),
            ),
          ),
        );
        if (Option.isNone(address)) return reject(404);
        const session = await verifyBrowserSession();
        if (!session) return reject(401);
        if (session.subjectId !== address.value.id) return reject(403);
        if (request.method === "HEAD") return reject(204);
        if (request.method !== "GET") return reject(405);
        if (request.headers.get("origin") !== new URL(env.APP_ORIGIN).origin)
          return reject(403);
        if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
          return reject(426);
        const object = objectForAccount(session.subjectId);
        if (!object) return reject(503);
        await object.project();
        const forwarded = await Effect.runPromise(
          SyncCloudflare.prepareRequest(contract, {
            request,
            address: address.value,
            identity: {
              actorId: session.subjectId,
              principal: {
                _tag: "Browser",
                accountId: session.subjectId,
                sessionId: session.sessionId,
                securityRevision: session.securityRevision,
              },
              expiresAtMillis: DateTime.toEpochMillis(session.expiresAt),
            },
          }),
        );
        return await object.fetch(forwarded);
      } catch {
        return reject(503);
      }
    };
    if (path.startsWith(`${linksSyncPath}/`))
      return serveReplica(SavedLinksSource, (id) =>
        env.SAVED_LINKS?.getByName(replicaObjectName("links", id)),
      );
    if (path.startsWith(`${filesSyncPath}/`))
      return serveReplica(FilesIndexSource, (id) =>
        env.FILES_INDEX?.getByName(replicaObjectName("files", id)),
      );

    if (path.startsWith(`${TaskVersionSource.path}/`))
      return serveReplica(TaskVersionSource, (id) =>
        env.TASKS_REPLICA?.getByName(replicaObjectName("tasks", id)),
      );

    if (path === replicaProbePath) {
      const { REPLICA_PROBE_KEY: key, RELEASE_SHA: sha } = env;
      if (
        request.method !== "POST" ||
        !key ||
        !sha ||
        !(await verifyReplicaProbe(request, key, sha))
      )
        return new Response(null, { status: 404, headers: privateHeaders });
      const health = await Promise.all([
        probeReplica(
          TaskVersionSource,
          env.TASKS_REPLICA?.getByName(replicaObjectName("tasks", ownerId)),
          ownerId,
        ),
        probeReplica(
          FilesIndexSource,
          env.FILES_INDEX?.getByName(replicaObjectName("files", ownerId)),
          ownerId,
        ),
      ]);
      const [tasks, files] = health;
      return Response.json(
        { tasks, files },
        { status: health.every(Boolean) ? 200 : 503, headers: privateHeaders },
      );
    }

    const browserMailbox = async (id: string, accountId: string) => {
      if (!Schema.is(MailboxId)(id)) return null;
      const mailbox = await findMailbox(env.DB, id, accountId);
      if (mailbox || id !== defaultMailboxId || accountId !== ownerId)
        return mailbox;
      await ensureDefaultMailbox(env.DB, env.INBOX_EMAIL_FROM);
      return findMailbox(env.DB, id, accountId);
    };
    const browserMailboxes = async (accountId: string) => {
      if (accountId === ownerId)
        await browserMailbox(defaultMailboxId, accountId);
      return readableMailboxes(env.DB, accountId);
    };
    if (path === workspaceEventsPath || path === taskRunnerEventsPath) {
      if (request.method !== "GET")
        return new Response(null, {
          status: 405,
          headers: { ...privateHeaders, allow: "GET" },
        });
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
        return new Response(null, { status: 426, headers: privateHeaders });
      if (
        path === workspaceEventsPath &&
        request.headers.get("origin") !== new URL(env.APP_ORIGIN).origin
      )
        return new Response(null, { status: 403, headers: privateHeaders });
      try {
        if (path === taskRunnerEventsPath) {
          const token = await Effect.runPromise(
            requireCliScope(taskRunnerScope).pipe(
              Effect.catchTags({
                InvalidCliToken: () => Effect.succeed(401 as const),
                InsufficientCliScope: () => Effect.succeed(403 as const),
              }),
              Effect.provideService(
                HttpServerRequest.HttpServerRequest,
                HttpServerRequest.fromWeb(request),
              ),
              Effect.provide(database),
            ),
          );
          if (typeof token === "number" || token.ownerId !== ownerId)
            return new Response(null, {
              status: typeof token === "number" ? token : 403,
              headers: privateHeaders,
            });
          return await env.INBOX_UPDATES.getByName(defaultMailboxId).fetch(
            request.url,
            {
              headers: {
                upgrade: "websocket",
                [runnerSocketTokenHeader]: token.id,
              },
            },
          );
        }
        const session = await verifyBrowserSession();
        if (!session)
          return new Response(null, { status: 401, headers: privateHeaders });
        const mailboxId =
          url.searchParams.get(mailboxParameter) ??
          (session.subjectId === ownerId ? defaultMailboxId : null);
        if (
          mailboxId !== null &&
          !(await browserMailboxes(session.subjectId)).some(
            ({ id }) => id === mailboxId,
          )
        )
          return new Response(null, { status: 403, headers: privateHeaders });
        // Return the native response so its WebSocket survives the upgrade.
        return await env.INBOX_UPDATES.getByName(
          mailboxId ?? workspaceSocketName(session.subjectId),
        ).fetch(request.url, {
          headers: {
            upgrade: "websocket",
            ...(mailboxId
              ? { [workspaceSessionHeaders.mailbox]: mailboxId }
              : {}),
            [workspaceSessionHeaders.account]: session.subjectId,
            [workspaceSessionHeaders.id]: session.sessionId,
            [workspaceSessionHeaders.revision]: session.securityRevision,
          },
        });
      } catch {
        return new Response(null, { status: 503, headers: privateHeaders });
      }
    }
    if (isBitwardenPath(path)) {
      try {
        return await bitwardenFetch(
          request,
          url,
          env,
          async () => {
            const session = await verifyBrowserSession();
            return session?.subjectId === ownerId
              ? {
                  ownerId: session.subjectId,
                  sessionId: session.sessionId,
                  securityRevision: session.securityRevision,
                }
              : null;
          },
          defer,
        );
      } catch {
        return Response.json(
          { error: "temporarily_unavailable" },
          { status: 503, headers: privateHeaders },
        );
      }
    }
    if (path === searchApi)
      return searchResponse(
        env.DB,
        url.searchParams,
        request,
        verifyBrowserSession,
      );
    if (path === homeApi && request.method === "GET") {
      const reply = (body: unknown, status = 200) =>
        Response.json(body, { status, headers: privateHeaders });
      try {
        const session = await verifyBrowserSession();
        if (!session) return reply({ error: "Sign in required" }, 401);
        const source = url.searchParams.get("source");
        if (source !== null && !Schema.is(HomeRequestSource)(source))
          return reply({ error: "Invalid Home source" }, 400);
        const account = session.subjectId;
        const feed = await readHome(
          env.DB,
          account,
          () => browserMailboxes(account),
          source,
          Date.now(),
        );
        return reply(feed);
      } catch {
        return reply({ error: "Home is unavailable. Try again." }, 503);
      }
    }
    let mailRoutes: ReturnType<typeof inboxRoutes> = Layer.empty;
    if (path === inboxApiPath || path.startsWith(`${inboxApiPath}/`)) {
      const session = await verifyBrowserSession();
      if (!session)
        return Response.json(
          { error: "Sign in required" },
          {
            status: 401,
            headers: privateHeaders,
          },
        );
      const accountId = session.subjectId;
      const isOwner = accountId === ownerId;
      const mailError = (error: string, status: number) =>
        Response.json({ error }, { status, headers: privateHeaders });
      const requested = url.searchParams.get(mailboxParameter);
      const composePost = path === inboxSendPath && request.method === "POST";
      const invitationPost =
        request.method === "POST" && inboxInvitationRequest(path);
      const loadSenders = () => webMailSenders(env, accountId);
      if (!isOwner) {
        const readId = path.slice(inboxApiPath.length + 1).split("/");
        const updatesReadStatus =
          request.method === "PATCH" &&
          readId.length === 2 &&
          readId[1] === "read" &&
          Schema.is(InboxMessageId)(readId[0]);
        const archiveId = path
          .slice(conversationsApiPath.length + 1)
          .split("/");
        const updatesArchive =
          request.method === "PATCH" &&
          path.startsWith(`${conversationsApiPath}/`) &&
          archiveId.length === 2 &&
          archiveId[1] === "archive" &&
          Schema.is(InboxMessageId)(archiveId[0]);
        if (
          (!composePost &&
            !invitationPost &&
            !updatesReadStatus &&
            !updatesArchive &&
            request.method !== "GET") ||
          path === noiseSendersApiPath ||
          path === trashApiPath ||
          path.startsWith(`${trashApiPath}/`)
        )
          return mailError("Request not allowed.", 403);
      }
      const mailboxes = await browserMailboxes(accountId);
      if (path === readableMailboxesPath && request.method === "GET") {
        const senders = await loadSenders();
        const manageableMailboxIds = mailboxes
          .filter(({ canManage }) => canManage === 1)
          .map(({ id }) => id);
        return Response.json(
          Schema.encodeSync(ReadableMailboxes)({
            mailboxes,
            ...(manageableMailboxIds.length > 0
              ? { manageableMailboxIds }
              : {}),
            ...webSenderCapabilities(senders, !isOwner),
          }),
          { headers: privateHeaders },
        );
      }
      const ids = mailboxes
        .filter(({ id }) => requested === null || id === requested)
        .map(({ id }) => id);
      // Compose uses the account's From identities across all readable mailboxes.
      // Keep these endpoints available to refresh a draft after its last grant is revoked.
      const compose =
        !isOwner &&
        (composePost ||
          (path === inboxSendersPath && request.method === "GET"));
      const primary = compose ? defaultMailboxId : ids[0];
      if (!primary) return mailError("Mailbox is unavailable.", 403);
      const identities = compose
        ? []
        : await mailboxIdentities(mailDatabase(env.DB, primary), ids);
      const senders = isOwner || compose ? await loadSenders() : [];
      const mailboxAddresses = identities.map(({ address }) => address);
      const receivingAddress =
        identities.find(
          ({ canReceive, canSend }) => canReceive === 1 && canSend === 1,
        )?.address ??
        identities.find(({ canReceive }) => canReceive === 1)?.address;
      const storeFor = (id: string) => ({
        ...scopeMailStore(env, id, accountId),
        accountId,
        INBOX_EMAIL_FROM: isOwner ? senders[0]?.address : undefined,
        receivingAddress,
        mailboxAddresses,
      });
      const replyStore = async (id: string) =>
        storeFor((await messageMailbox(env, ids, id)) ?? primary);
      const sharedReplyStore = async (id: string) => {
        const readable = await browserMailboxes(accountId);
        const mailboxId = await messageMailbox(
          env,
          readable.map(({ id }) => id),
          id,
        );
        return mailboxId ? storeFor(mailboxId) : null;
      };
      let store = storeFor(primary);
      if (!compose && ids.length > 1) {
        const segments = path.slice(inboxApiPath.length + 1).split("/");
        const id = segments.find(Schema.is(MailMessageId));
        if (id) {
          const found = await messageMailbox(env, ids, id);
          if (!found && !isOwner) return mailError("Message not found", 404);
          store = storeFor(found ?? primary);
        } else if (
          path.startsWith(`${trashBatchApiPath}/`) &&
          Schema.is(TrashBatchId)(segments[2])
        )
          store = storeFor(
            (await batchMailbox(env, ids, segments[2])) ?? primary,
          );
      }
      mailRoutes = inboxRoutes(
        http,
        store,
        defer,
        {
          senders,
          loadSenders,
          storeFor: (id) => scopeMailStore(env, id),
          defaultFrom: env.INBOX_EMAIL_FROM,
          ...(!isOwner && composePost ? { sharedReplyStore } : {}),
        },
        ids.length > 1 ? { stores: ids.map(storeFor), replyStore } : undefined,
      );
    }
    const app = HttpRouter.toWebHandler(
      Layer.mergeAll(
        HttpRouter.add(
          "GET",
          "/api/health",
          HttpServerResponse.json(
            {
              ok: true,
              sha: env.RELEASE_SHA || undefined,
              versionId: env.VERSION_METADATA?.id,
              replicaFormats,
            },
            { headers: privateHeaders },
          ),
        ),
        mcpOAuth.routes,
        mcpRoutes(env, notifyItemChange, defer, notifyLinks),
        Layer.mergeAll(
          accountInvitationRoutes(http, env, emailTransport !== disabledEmail),
          accountRoutes(http, env.DB, {
            enabled: emailTransport !== disabledEmail,
            accepted: () => emailAccepted,
            limit: (input) => env.ACCOUNT_EMAIL_LIMIT.limit(input),
          }),
          teamRoutes(http, env.DB),
          chatRoutes(
            http,
            env,
            notifyConversation,
            notifyMemberships,
            (id, wakeRunner) => {
              defer(publishChange(ownerId, chatChannelChanged(id)));
              if (wakeRunner) defer(publishChange(ownerId, projectChatQueued));
            },
          ),
          pushRoutes(http, env),
          emailChangeRoutes(
            http,
            secret,
            emailTransport !== disabledEmail,
            (input) => env.ACCOUNT_EMAIL_LIMIT.limit(input),
            env.DB,
            async ({ to, subject, text }) => {
              await ensureDefaultMailbox(env.DB, env.INBOX_EMAIL_FROM);
              const from = env.EMAIL_FROM ?? "account@orumai.app";
              const headers = new Headers({
                from,
                to,
                subject,
                "content-type": "text/plain; charset=utf-8",
              });
              const raw =
                [...headers]
                  .map(([name, value]) => `${name}: ${value}`)
                  .join("\r\n") + `\r\n\r\n${text}\r\n`;
              await storeIncomingMail(
                env,
                defaultMailboxId,
                { from, to, headers },
                raw,
              );
              defer(
                notifyInbox({
                  ...env,
                  DB: mailDatabase(env.DB, defaultMailboxId),
                }),
              );
            },
            (accountId) =>
              defer(publishChange(accountId, mailboxAccessChanged)),
          ),
          passwordRecoveryRoutes(http, emailTransport !== disabledEmail),
          linksRoutes(http, env.DB),
          mailRoutes,
          mailSettingsRoutes(http, env, (accountId) =>
            defer(publishChange(accountId, mailboxAccessChanged)),
          ),
          mailImportRoutes(env, defer),
          peopleRoutes(http, env, defer),
          calendarRoutes(http, env),
          tasksRoutes(http, env, defer, notifyItemChange),
          filesRoutes(http, env, notifyItemChange),
          vaultSetupRoutes(http, env.DB),
          vaultItemRoutes(http, env.DB),
          vaultManagementRoutes(http, env, defer),
          vaultAttachmentRoutes(http, env, defer),
          bitwardenDeviceRoutes(http),
          cliTokenRoutes(http),
          cliLoginRoutes(http),
          extensionAccessRoutes(http),
          extensionVaultRoutes,
          mcpGrantRoutes(http, env.APP_ORIGIN),
        ).pipe(http.middleware),
        http.routes(),
      ).pipe(
        Layer.provideMerge(
          mcpOAuthLayer(
            env.APP_ORIGIN,
            Redacted.make(env.MCP_OAUTH_SECRET),
            env.DB,
          ).pipe(Layer.provide(database)),
        ),
        Layer.provide(
          http.layer.pipe(
            Layer.provide(dependencies),
            Layer.provide(resetLinkRenderer(env.APP_ORIGIN)),
          ),
        ),
        HttpRouter.provideRequest(dependencies),
        HttpRouter.provideRequest(database),
        HttpRouter.provideRequest(Layer.succeed(notifySavedLinks, notifyLinks)),
        Layer.provide(HttpServer.layerServices),
      ),
      {
        disableLogger: true,
      },
    );

    try {
      if (
        request.method === "GET" &&
        path === mcpOAuth.paths.authorize &&
        url.searchParams.get("response_type") === "code" &&
        !url.searchParams.has("scope")
      ) {
        url.searchParams.set("scope", defaultMcpScopes.join(" "));
        return await app.handler(new Request(url, request));
      }
      const signingOut =
        path === "/api/auth/signOut" && request.method === "POST";
      const signingOutSession = signingOut
        ? await verifyBrowserSession()
        : null;
      const response = await app.handler(request);
      if (response.ok && signingOutSession)
        await removeSessionPush(env.DB, signingOutSession.sessionId);
      return response;
    } finally {
      await app.dispose();
    }
  },
};
