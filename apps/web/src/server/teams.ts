import type { D1Database } from "@cloudflare/workers-types";
import { ByteSize, Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  TeamDetail,
  teamInviteRecipientUnavailable,
  TeamList,
  teamsApi,
} from "../teams-contract.ts";
import {
  AddWorkspaceMember,
  CreateWorkspace,
  InviteWorkspaceMember,
  RenameWorkspace,
  WorkspaceDetail,
  WorkspaceId,
  WorkspaceList,
  workspaceInviteRecipientUnavailable,
  workspaceMembershipPaths,
  WorkspaceName,
  workspacesApi,
} from "../workspaces-contract.ts";
import { jsonError, privateHeaders } from "./api-response.ts";
import { AppAuth, type authHttp } from "./auth.ts";

const readBody = <A>(schema: Schema.Decoder<A>) =>
  HttpServerRequest.schemaBodyJson(schema).pipe(
    Effect.provideService(
      HttpServerRequest.MaxBodySize,
      ByteSize.kibibytes(16),
    ),
    Effect.option,
  );

const sessionAccount = Effect.gen(function* () {
  const auth = yield* AppAuth;
  return (yield* auth.requireSession).subjectId;
});

const recipientUnavailable =
  "No active Orumai account uses that sign-in email.";
const noContent = () =>
  HttpServerResponse.empty({ status: 204, headers: privateHeaders });

const membershipRoutes = (
  http: ReturnType<typeof authHttp>,
  db: D1Database,
  base: typeof workspacesApi | typeof teamsApi,
) => {
  const legacy = base === teamsApi;
  const paths = workspaceMembershipPaths(base);
  const noun = legacy ? "team" : "workspace";
  const notFound = () =>
    jsonError(404, legacy ? "Team not found." : "Workspace not found.");
  const ownerRequired = () =>
    jsonError(403, `Only the ${noun} owner can manage members.`);
  const invalidName = () => jsonError(400, `Enter a ${noun} name.`);
  const renameDenied = () =>
    jsonError(403, `Only the ${noun} owner can rename this ${noun}.`);
  const membershipClosed = () =>
    legacy
      ? notFound()
      : jsonError(
          403,
          "Invitations and new members are unavailable for your initial workspace.",
        );

  const handle = <E, R>(
    effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  ) =>
    effect.pipe(
      Effect.catch((error) => {
        const failure: unknown = error;
        const tag =
          typeof failure === "object" && failure !== null && "_tag" in failure
            ? failure._tag
            : null;
        if (tag === "AuthenticationRequired")
          return jsonError(401, "Sign in required.");
        if (tag === "HookDenied") return jsonError(403, "Request not allowed.");
        return jsonError(
          503,
          legacy
            ? "Teams are unavailable. Try again."
            : "Workspaces are unavailable. Try again.",
        );
      }),
      Effect.withTracerEnabled(false),
    );

  const list = Effect.gen(function* () {
    const accountId = yield* sessionAccount;
    const { results } = yield* Effect.tryPromise(() =>
      db
        .prepare(
          `
        SELECT t.id, t.name, 'owner' AS role, NULL AS invitationId,
          w.workspace_id IS NOT NULL AS isInitial
        FROM teams t LEFT JOIN account_initial_workspaces w ON w.workspace_id = t.id
        WHERE t.owner_id = ?1
        UNION ALL
        SELECT t.id, t.name, 'member', CASE WHEN m.accepted_at IS NULL THEN m.invitation_id END, 0
        FROM team_memberships m JOIN teams t ON t.id = m.team_id
        WHERE m.account_id = ?1 AND NOT EXISTS (
          SELECT 1 FROM account_initial_workspaces w WHERE w.workspace_id = t.id
        )
        ORDER BY name COLLATE NOCASE, id
      `,
        )
        .bind(accountId)
        .all<{
          id: string;
          name: string;
          role: "owner" | "member";
          invitationId: string | null;
          isInitial: number;
        }>(),
    );
    let initialWorkspace: typeof WorkspaceList.Type.initialWorkspace = null;
    const workspaces: (typeof WorkspaceList.Type.workspaces)[number][] = [];
    const invitations: (typeof WorkspaceList.Type.invitations)[number][] = [];
    for (const { id, name, role, invitationId, isInitial } of results) {
      if (isInitial) initialWorkspace = { id, name, role };
      else if (invitationId === null) workspaces.push({ id, name, role });
      else invitations.push({ id: invitationId, name });
    }
    const options = { headers: privateHeaders };
    return legacy
      ? yield* HttpServerResponse.schemaJson(TeamList)(
          { teams: workspaces, invitations },
          options,
        )
      : yield* HttpServerResponse.schemaJson(WorkspaceList)(
          { initialWorkspace, workspaces, invitations },
          options,
        );
  });

  const create = Effect.gen(function* () {
    const accountId = yield* sessionAccount;
    const body = yield* readBody(CreateWorkspace);
    if (body._tag === "None") return yield* invalidName();
    const id = crypto.randomUUID();
    yield* Effect.tryPromise(() =>
      db
        .prepare("INSERT INTO teams (id, name, owner_id) VALUES (?, ?, ?)")
        .bind(id, body.value.name, accountId)
        .run(),
    );
    return HttpServerResponse.empty({ status: 201, headers: privateHeaders });
  });

  const findWorkspace = (id: string, accountId: string) =>
    Effect.tryPromise(() =>
      db
        .prepare(
          `
        SELECT t.name, t.name_revision AS revision, w.workspace_id IS NULL AS membershipOpen,
          CASE WHEN t.owner_id = ?2 THEN 'owner' ELSE 'member' END AS role
        FROM teams t LEFT JOIN account_initial_workspaces w ON w.workspace_id = t.id
        WHERE t.id = ?1 AND (t.owner_id = ?2 OR (
          w.workspace_id IS NULL AND EXISTS (
            SELECT 1 FROM team_memberships m
            WHERE m.team_id = t.id AND m.account_id = ?2 AND m.accepted_at IS NOT NULL
          )
        ))
      `,
        )
        .bind(id, accountId)
        .first<{
          name: string;
          revision: number;
          role: "owner" | "member";
          membershipOpen: number;
        }>(),
    ).pipe(
      Effect.map((row) =>
        row && (!legacy || row.membershipOpen)
          ? { ...row, membershipOpen: Boolean(row.membershipOpen) }
          : null,
      ),
    );

  const detail = Effect.gen(function* () {
    const accountId = yield* sessionAccount;
    const { workspaceId } = yield* HttpRouter.params;
    if (!Schema.is(WorkspaceId)(workspaceId)) return yield* notFound();
    const workspace = yield* findWorkspace(workspaceId, accountId);
    if (!workspace) return yield* notFound();
    const members: (typeof WorkspaceDetail.Type.members)[number][] = [];
    const invitations: (typeof WorkspaceDetail.Type.invitations)[number][] = [];
    if (workspace.role === "owner") {
      const { results } = yield* Effect.tryPromise(() =>
        db
          .prepare(
            `
          SELECT r.accountId, r.invitationId, r.acceptedAt, i.value AS email
          FROM (
            SELECT owner_id AS accountId, NULL AS invitationId, NULL AS acceptedAt
            FROM teams WHERE id = ?1
            UNION ALL
            SELECT account_id, invitation_id, accepted_at
            FROM team_memberships WHERE team_id = ?1
          ) r
          LEFT JOIN oneapp_auth_identifiers i
            ON i.subject_id = r.accountId AND i.namespace = 'email' AND i.active = 1
          ORDER BY r.invitationId IS NOT NULL, i.value, r.accountId
        `,
          )
          .bind(workspaceId)
          .all<{
            accountId: string;
            invitationId: string | null;
            acceptedAt: number | null;
            email: string | null;
          }>(),
      );
      for (const { accountId, invitationId, acceptedAt, email } of results) {
        if (invitationId === null)
          members.push({ accountId, email, role: "owner" });
        else if (acceptedAt !== null)
          members.push({ accountId, email, role: "member" });
        else invitations.push({ id: invitationId, email });
      }
    }
    const response = { id: workspaceId, ...workspace, members, invitations };
    const options = { headers: privateHeaders };
    return legacy
      ? yield* HttpServerResponse.schemaJson(TeamDetail)(response, options)
      : yield* HttpServerResponse.schemaJson(WorkspaceDetail)(
          response,
          options,
        );
  });

  const rename = Effect.gen(function* () {
    const accountId = yield* sessionAccount;
    const { workspaceId } = yield* HttpRouter.params;
    if (!Schema.is(WorkspaceId)(workspaceId)) return yield* notFound();
    const workspace = yield* findWorkspace(workspaceId, accountId);
    if (!workspace) return yield* notFound();
    if (workspace.role !== "owner") return yield* renameDenied();
    const body = yield* readBody(RenameWorkspace);
    if (body._tag === "None") return yield* invalidName();
    const { name, revision } = body.value;
    const saved = yield* Effect.tryPromise(() =>
      db
        .prepare(
          `UPDATE teams SET name = ?1, name_revision = name_revision + 1
          WHERE id = ?2 AND owner_id = ?3 AND name_revision = ?4
          RETURNING name, name_revision AS revision`,
        )
        .bind(name, workspaceId, accountId, revision)
        .first<typeof WorkspaceName.Type>(),
    );
    if (saved)
      return yield* HttpServerResponse.schemaJson(WorkspaceName)(saved, {
        headers: privateHeaders,
      });
    const current = yield* findWorkspace(workspaceId, accountId);
    if (!current) return yield* notFound();
    if (current.role !== "owner") return yield* renameDenied();
    return yield* jsonError(
      409,
      `The ${noun} name changed since you opened it.`,
    );
  });

  const findRecipient = (email: string) =>
    Effect.tryPromise(() =>
      db
        .prepare(
          `
        SELECT a.id FROM oneapp_auth_identifiers i JOIN accounts a ON a.id = i.subject_id
        WHERE i.namespace = 'email' AND i.value = ? AND i.active = 1 AND a.active = 1
      `,
        )
        .bind(email)
        .first<{ id: string }>(),
    );

  const saveMembership = (direct: boolean) =>
    Effect.gen(function* () {
      const accountId = yield* sessionAccount;
      const { workspaceId } = yield* HttpRouter.params;
      if (!Schema.is(WorkspaceId)(workspaceId)) return yield* notFound();
      const workspace = yield* findWorkspace(workspaceId, accountId);
      if (!workspace) return yield* notFound();
      if (workspace.role !== "owner") return yield* ownerRequired();
      if (!workspace.membershipOpen) return yield* membershipClosed();
      const body = yield* readBody(
        direct ? AddWorkspaceMember : InviteWorkspaceMember,
      );
      if (body._tag === "None")
        return yield* jsonError(400, "Enter a valid email address.");
      const { email } = body.value;
      const recipient = yield* findRecipient(email);
      if (!recipient) {
        if (direct) return yield* jsonError(404, recipientUnavailable);
        return yield* HttpServerResponse.json(
          {
            error: recipientUnavailable,
            code: legacy
              ? teamInviteRecipientUnavailable
              : workspaceInviteRecipientUnavailable,
          },
          { status: 404, headers: privateHeaders },
        );
      }
      if (recipient.id === accountId)
        return yield* jsonError(409, `You already own this ${noun}.`);

      // Recheck the recipient at write time. Only a direct add can activate a pending row.
      const { results } = yield* Effect.tryPromise(() =>
        db
          .prepare(
            `
          INSERT INTO team_memberships (team_id, account_id, invitation_id, accepted_at)
          SELECT t.id, a.id, ?3, ?6 FROM teams t
          JOIN accounts a ON a.id = ?4 AND a.active = 1
          JOIN oneapp_auth_identifiers i ON i.subject_id = a.id
          WHERE t.id = ?1 AND t.owner_id = ?2
            AND i.namespace = 'email' AND i.value = ?5 AND i.active = 1
            AND NOT EXISTS (SELECT 1 FROM account_initial_workspaces w WHERE w.workspace_id = t.id)
          ON CONFLICT (team_id, account_id) DO UPDATE SET accepted_at = excluded.accepted_at
          WHERE excluded.accepted_at IS NOT NULL AND team_memberships.accepted_at IS NULL
          RETURNING account_id
        `,
          )
          .bind(
            workspaceId,
            accountId,
            crypto.randomUUID(),
            recipient.id,
            email,
            direct ? Date.now() : null,
          )
          .all(),
      );
      if (results.length)
        return HttpServerResponse.empty({
          status: 201,
          headers: privateHeaders,
        });
      if (direct) {
        if ((yield* findRecipient(email))?.id !== recipient.id)
          return yield* jsonError(404, recipientUnavailable);
        return yield* jsonError(409, "This account is already a member.");
      }
      return yield* jsonError(
        409,
        "This account is already a member, has a pending invitation, or no longer uses that email.",
      );
    });

  const accept = Effect.gen(function* () {
    const accountId = yield* sessionAccount;
    const { invitationId } = yield* HttpRouter.params;
    if (!Schema.is(WorkspaceId)(invitationId))
      return yield* jsonError(404, "Invitation not found.");
    const { results } = yield* Effect.tryPromise(() =>
      db
        .prepare(
          `
        UPDATE team_memberships SET accepted_at = COALESCE(accepted_at, ?1)
        WHERE invitation_id = ?2 AND account_id = ?3
          AND EXISTS (SELECT 1 FROM accounts a WHERE a.id = ?3 AND a.active = 1)
          AND NOT EXISTS (
            SELECT 1 FROM account_initial_workspaces w WHERE w.workspace_id = team_memberships.team_id
          )
        RETURNING invitation_id
      `,
        )
        .bind(Date.now(), invitationId, accountId)
        .all(),
    );
    if (!results.length) return yield* jsonError(404, "Invitation not found.");
    return noContent();
  });

  const remove = Effect.gen(function* () {
    const ownerId = yield* sessionAccount;
    const { workspaceId, accountId } = yield* HttpRouter.params;
    if (!Schema.is(WorkspaceId)(workspaceId)) return yield* notFound();
    if (!accountId) return yield* jsonError(404, "Member not found.");
    const workspace = yield* findWorkspace(workspaceId, ownerId);
    if (!workspace) return yield* notFound();
    if (workspace.role !== "owner") return yield* ownerRequired();
    const { results } = yield* Effect.tryPromise(() =>
      db
        .prepare(
          `
        DELETE FROM team_memberships
        WHERE team_id = ?1 AND account_id = ?2 AND accepted_at IS NOT NULL
          AND EXISTS (SELECT 1 FROM teams WHERE id = ?1 AND owner_id = ?3)
        RETURNING account_id
      `,
        )
        .bind(workspaceId, accountId, ownerId)
        .all(),
    );
    if (!results.length) return yield* jsonError(404, "Member not found.");
    return noContent();
  });

  return Layer.mergeAll(
    HttpRouter.add("GET", base, handle(list)),
    HttpRouter.add("POST", base, handle(http.protect(create))),
    HttpRouter.add("GET", paths.detail(":workspaceId"), handle(detail)),
    HttpRouter.add(
      "PATCH",
      paths.detail(":workspaceId"),
      handle(http.protect(rename)),
    ),
    HttpRouter.add(
      "POST",
      paths.invitations(":workspaceId"),
      handle(http.protect(saveMembership(false))),
    ),
    HttpRouter.add(
      "POST",
      paths.members(":workspaceId"),
      handle(http.protect(saveMembership(true))),
    ),
    HttpRouter.add(
      "POST",
      paths.accept(":invitationId"),
      handle(http.protect(accept)),
    ),
    HttpRouter.add(
      "DELETE",
      paths.member(":workspaceId", ":accountId"),
      handle(http.protect(remove)),
    ),
  );
};

export const workspaceMembershipRoutes = (
  http: ReturnType<typeof authHttp>,
  db: D1Database,
) =>
  Layer.merge(
    membershipRoutes(http, db, workspacesApi),
    membershipRoutes(http, db, teamsApi),
  );
