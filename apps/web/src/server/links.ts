import type { D1Database } from "@cloudflare/workers-types";
import {
  Link,
  LinkId,
  LinkList,
  type LinkScope,
  SaveLink,
  linksPath,
  linksReadScope,
  linksWriteScope,
  normalizeLinkUrl,
} from "@orumai/core/links";
import { ByteSize, Clock, Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { itemsVersionHeader } from "../item-sync-contract.ts";
import {
  linksAccountHeader,
  linksSequenceHeader,
} from "../links-sync-contract.ts";
import {
  type LinkVersions,
  notifySavedLinks,
  readLinksWithVersions,
  recordLinkDelete,
  recordLinkInsert,
} from "./links-outbox.ts";
import { jsonError, privateHeaders } from "./api-response.ts";
import { AppAuth, type authHttp } from "./auth.ts";
import {
  insufficientCliScopeResponse,
  invalidTokenResponse,
  requireCliScope,
} from "./cli-tokens.ts";
import {
  invalidExtensionResponse,
  requireExtensionToken,
} from "./extension-access.ts";

type LinkOwner = { id: string; browserSession: boolean };

const linkHeaders = (
  owner: LinkOwner,
  { sequence, itemVersion }: LinkVersions,
) => ({
  ...privateHeaders,
  [linksSequenceHeader]: String(sequence),
  // A scoped Links token cannot observe changes to other workspace items.
  ...(owner.browserSession
    ? { [itemsVersionHeader]: String(itemVersion) }
    : {}),
});

const linkOwner = (scope: typeof LinkScope.Type, allowExtension = false) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (request.headers.authorization !== undefined) {
      const token =
        allowExtension &&
        /^Bearer one_ext_/iu.test(request.headers.authorization)
          ? yield* requireExtensionToken("links")
          : yield* requireCliScope(scope);
      return { id: token.ownerId, browserSession: false };
    }

    const auth = yield* AppAuth;
    const session = yield* auth.requireSession;
    const expected = request.headers[linksAccountHeader];
    return expected === undefined || expected === session.subjectId
      ? { id: session.subjectId, browserSession: true }
      : null;
  });

const authRequired = () => jsonError(401, "Sign in required");

export const listSavedLinks = Effect.fnUntraced(function* (
  ownerId: string,
  limit = -1,
  offset = 0,
) {
  const sql = yield* SqlClient.SqlClient;
  const links = yield* sql<typeof Link.Type>`
    SELECT id, url, saved_at AS "savedAt"
    FROM links
    WHERE owner_id = ${ownerId}
    ORDER BY saved_at DESC, id DESC
    LIMIT ${limit} OFFSET ${offset}
  `;
  return links.map((link) => ({ ...link, url: normalizeLinkUrl(link.url) }));
});

const listLinks = (db: D1Database) =>
  Effect.gen(function* () {
    const owner = yield* linkOwner(linksReadScope);
    if (!owner) return yield* jsonError(403, "Account changed");
    const snapshot = yield* Effect.tryPromise(() =>
      readLinksWithVersions(db, owner.id),
    );
    return yield* HttpServerResponse.schemaJson(LinkList)(snapshot.links, {
      headers: linkHeaders(owner, snapshot),
    });
  }).pipe(
    Effect.catchTags({
      AuthenticationRequired: authRequired,
      InvalidCliToken: invalidTokenResponse,
      InsufficientCliScope: insufficientCliScopeResponse,
      InvalidExtensionToken: invalidExtensionResponse,
    }),
  );

export const insertSavedLink = Effect.fnUntraced(function* (
  db: D1Database,
  ownerId: string,
  url: typeof SaveLink.Type.url,
) {
  const link = {
    id: crypto.randomUUID(),
    url: normalizeLinkUrl(url),
    savedAt: yield* Clock.currentTimeMillis,
  };
  const versions = yield* Effect.tryPromise(() =>
    recordLinkInsert(db, ownerId, link),
  );
  const notify = yield* notifySavedLinks;
  yield* Effect.sync(() => notify(ownerId));
  return { link, ...versions };
});

const saveLink = Effect.fnUntraced(function* (
  db: D1Database,
  owner: LinkOwner,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const contentType = request.headers["content-type"]
    ?.split(";", 1)[0]
    ?.trim()
    .toLowerCase();
  if (contentType !== "application/json")
    return yield* jsonError(415, "Expected a JSON request");

  const input = yield* HttpServerRequest.schemaBodyJson(SaveLink).pipe(
    Effect.provideService(
      HttpServerRequest.MaxBodySize,
      ByteSize.kibibytes(16),
    ),
    Effect.option,
  );
  if (input._tag === "None")
    return yield* jsonError(
      400,
      "Enter a valid HTTP or HTTPS URL without credentials",
    );

  const result = yield* insertSavedLink(db, owner.id, input.value.url);
  return yield* HttpServerResponse.schemaJson(Link)(result.link, {
    status: 201,
    headers: linkHeaders(owner, result),
  });
});

export const deleteSavedLink = Effect.fnUntraced(function* (
  db: D1Database,
  ownerId: string,
  id: string,
) {
  const result = yield* Effect.tryPromise(() =>
    recordLinkDelete(db, ownerId, id),
  );
  const notify = yield* notifySavedLinks;
  if (result.removed) yield* Effect.sync(() => notify(ownerId));
  return result;
});

const deleteLink = Effect.fnUntraced(function* (
  db: D1Database,
  owner: LinkOwner,
) {
  const { id } = yield* HttpRouter.params;
  if (!Schema.is(LinkId)(id)) return yield* jsonError(400, "Invalid link ID");
  const result = yield* deleteSavedLink(db, owner.id, id);
  const headers = linkHeaders(owner, result);
  return result.removed
    ? HttpServerResponse.empty({ status: 204, headers })
    : HttpServerResponse.setHeaders(
        yield* jsonError(404, "Link not found"),
        headers,
      );
});

export const linksRoutes = (
  http: ReturnType<typeof authHttp>,
  db: D1Database,
) =>
  Layer.mergeAll(
    HttpRouter.add("GET", linksPath, listLinks(db)),
    HttpRouter.add(
      "DELETE",
      `${linksPath}/:id`,
      Effect.gen(function* () {
        const owner = yield* linkOwner(linksWriteScope);
        if (!owner) return yield* jsonError(403, "Account changed");
        const remove = deleteLink(db, owner);
        return yield* owner.browserSession ? http.protect(remove) : remove;
      }).pipe(
        Effect.catchTags({
          AuthenticationRequired: authRequired,
          HookDenied: () => jsonError(403, "Request not allowed"),
          InvalidCliToken: invalidTokenResponse,
          InsufficientCliScope: insufficientCliScopeResponse,
          InvalidExtensionToken: invalidExtensionResponse,
        }),
      ),
    ),
    HttpRouter.add(
      "POST",
      linksPath,
      Effect.gen(function* () {
        const owner = yield* linkOwner(linksWriteScope, true);
        if (!owner) return yield* jsonError(403, "Account changed");
        const save = saveLink(db, owner);
        return yield* owner.browserSession ? http.protect(save) : save;
      }).pipe(
        Effect.catchTags({
          AuthenticationRequired: authRequired,
          HookDenied: () => jsonError(403, "Request not allowed"),
          InvalidCliToken: invalidTokenResponse,
          InsufficientCliScope: insufficientCliScopeResponse,
          InvalidExtensionToken: invalidExtensionResponse,
        }),
      ),
    ),
  );
