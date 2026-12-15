import type { D1Database } from "@cloudflare/workers-types";
import { ByteSize, Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  acceptTeamInvitationApi,
  AddTeamMember,
  CreateTeam,
  InviteTeamMember,
  RenameTeam,
  teamApi,
  TeamDetail,
  TeamId,
  teamInvitationsApi,
  teamInviteRecipientUnavailable,
  TeamList,
  teamMemberApi,
  teamMembersApi,
  TeamName,
  teamsApi,
} from "../teams-contract.ts";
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

const teamNotFound = () => jsonError(404, "Team not found.");
const ownerRequired = () =>
  jsonError(403, "Only the team owner can manage members.");
const recipientUnavailable =
  "No active Orumai account uses that sign-in email.";
const noContent = () =>
  HttpServerResponse.empty({ status: 204, headers: privateHeaders });

export const teamRoutes = (
  http: ReturnType<typeof authHttp>,
  db: D1Database,
) => {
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
        return jsonError(503, "Teams are unavailable. Try again.");
      }),
      Effect.withTracerEnabled(false),
    );

  const list = Effect.gen(function* () {
    const accountId = yield* sessionAccount;
    const { results } = yield* Effect.tryPromise(() =>
      db
        .prepare(
          `
        SELECT id, name, 'owner' AS role, NULL AS invitationId
        FROM teams t WHERE owner_id = ?1 AND NOT EXISTS (
          SELECT 1 FROM account_initial_workspaces w WHERE w.workspace_id = t.id
        )
        UNION ALL
        SELECT t.id, t.name, 'member', CASE WHEN m.accepted_at IS NULL THEN m.invitation_id END
        FROM team_memberships m JOIN teams t ON t.id = m.team_id
        WHERE m.account_id = ?1
        ORDER BY name COLLATE NOCASE, id
      `,
        )
        .bind(accountId)
        .all<{
          id: string;
          name: string;
          role: "owner" | "member";
          invitationId: string | null;
        }>(),
    );
    const teams: (typeof TeamList.Type.teams)[number][] = [];
    const invitations: (typeof TeamList.Type.invitations)[number][] = [];
    for (const { id, name, role, invitationId } of results) {
      if (invitationId === null) teams.push({ id, name, role });
      else invitations.push({ id: invitationId, name });
    }
    return yield* HttpServerResponse.schemaJson(TeamList)(
      { teams, invitations },
      {
        headers: privateHeaders,
      },
    );
  });

  const create = Effect.gen(function* () {
    const accountId = yield* sessionAccount;
    const body = yield* readBody(CreateTeam);
    if (body._tag === "None")
      return yield* jsonError(400, "Enter a team name.");
    const id = crypto.randomUUID();
    yield* Effect.tryPromise(() =>
      db
        .prepare("INSERT INTO teams (id, name, owner_id) VALUES (?, ?, ?)")
        .bind(id, body.value.name, accountId)
        .run(),
    );
    return HttpServerResponse.empty({ status: 201, headers: privateHeaders });
  });

  const findTeam = (id: string, accountId: string) =>
    Effect.tryPromise(() =>
      db
        .prepare(
          `
        SELECT t.name, t.name_revision AS revision,
          CASE WHEN t.owner_id = ?2 THEN 'owner' ELSE 'member' END AS role
        FROM teams t
        WHERE t.id = ?1 AND NOT EXISTS (
          SELECT 1 FROM account_initial_workspaces w WHERE w.workspace_id = t.id
        ) AND (t.owner_id = ?2 OR EXISTS (
          SELECT 1 FROM team_memberships m
          WHERE m.team_id = t.id AND m.account_id = ?2 AND m.accepted_at IS NOT NULL
        ))
      `,
        )
        .bind(id, accountId)
        .first<{
          name: string;
          revision: number;
          role: "owner" | "member";
        }>(),
    );

  const detail = Effect.gen(function* () {
    const accountId = yield* sessionAccount;
    const { teamId } = yield* HttpRouter.params;
    if (!Schema.is(TeamId)(teamId)) return yield* teamNotFound();
    const team = yield* findTeam(teamId, accountId);
    if (!team) return yield* teamNotFound();
    const members: (typeof TeamDetail.Type.members)[number][] = [];
    const invitations: (typeof TeamDetail.Type.invitations)[number][] = [];
    if (team.role === "owner") {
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
          .bind(teamId)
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
    return yield* HttpServerResponse.schemaJson(TeamDetail)(
      { id: teamId, ...team, members, invitations },
      { headers: privateHeaders },
    );
  });

  const rename = Effect.gen(function* () {
    const accountId = yield* sessionAccount;
    const { teamId } = yield* HttpRouter.params;
    if (!Schema.is(TeamId)(teamId)) return yield* teamNotFound();
    const team = yield* findTeam(teamId, accountId);
    if (!team) return yield* teamNotFound();
    if (team.role !== "owner")
      return yield* jsonError(403, "Only the team owner can rename this team.");
    const body = yield* readBody(RenameTeam);
    if (body._tag === "None")
      return yield* jsonError(400, "Enter a team name.");
    const { name, revision } = body.value;
    const saved = yield* Effect.tryPromise(() =>
      db
        .prepare(
          `UPDATE teams SET name = ?1, name_revision = name_revision + 1
          WHERE id = ?2 AND owner_id = ?3 AND name_revision = ?4
          RETURNING name, name_revision AS revision`,
        )
        .bind(name, teamId, accountId, revision)
        .first<typeof TeamName.Type>(),
    );
    if (saved)
      return yield* HttpServerResponse.schemaJson(TeamName)(saved, {
        headers: privateHeaders,
      });
    const current = yield* findTeam(teamId, accountId);
    if (!current) return yield* teamNotFound();
    if (current.role !== "owner")
      return yield* jsonError(403, "Only the team owner can rename this team.");
    return yield* jsonError(409, "The team name changed since you opened it.");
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
      const { teamId } = yield* HttpRouter.params;
      if (!Schema.is(TeamId)(teamId)) return yield* teamNotFound();
      const team = yield* findTeam(teamId, accountId);
      if (!team) return yield* teamNotFound();
      if (team.role !== "owner") return yield* ownerRequired();
      const body = yield* readBody(direct ? AddTeamMember : InviteTeamMember);
      if (body._tag === "None")
        return yield* jsonError(400, "Enter a valid email address.");
      const { email } = body.value;
      const recipient = yield* findRecipient(email);
      if (!recipient) {
        if (direct) return yield* jsonError(404, recipientUnavailable);
        return yield* HttpServerResponse.json(
          { error: recipientUnavailable, code: teamInviteRecipientUnavailable },
          { status: 404, headers: privateHeaders },
        );
      }
      if (recipient.id === accountId)
        return yield* jsonError(409, "You already own this team.");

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
          ON CONFLICT (team_id, account_id) DO UPDATE SET accepted_at = excluded.accepted_at
          WHERE excluded.accepted_at IS NOT NULL AND team_memberships.accepted_at IS NULL
          RETURNING account_id
        `,
          )
          .bind(
            teamId,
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
    if (!Schema.is(TeamId)(invitationId))
      return yield* jsonError(404, "Invitation not found.");
    const { results } = yield* Effect.tryPromise(() =>
      db
        .prepare(
          `
        UPDATE team_memberships SET accepted_at = COALESCE(accepted_at, ?)
        WHERE invitation_id = ? AND account_id = ?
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
    const { teamId, accountId } = yield* HttpRouter.params;
    if (!Schema.is(TeamId)(teamId)) return yield* teamNotFound();
    if (!accountId) return yield* jsonError(404, "Member not found.");
    const team = yield* findTeam(teamId, ownerId);
    if (!team) return yield* teamNotFound();
    if (team.role !== "owner") return yield* ownerRequired();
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
        .bind(teamId, accountId, ownerId)
        .all(),
    );
    if (!results.length) return yield* jsonError(404, "Member not found.");
    return noContent();
  });

  return Layer.mergeAll(
    HttpRouter.add("GET", teamsApi, handle(list)),
    HttpRouter.add("POST", teamsApi, handle(http.protect(create))),
    HttpRouter.add("GET", teamApi(":teamId"), handle(detail)),
    HttpRouter.add("PATCH", teamApi(":teamId"), handle(http.protect(rename))),
    HttpRouter.add(
      "POST",
      teamInvitationsApi(":teamId"),
      handle(http.protect(saveMembership(false))),
    ),
    HttpRouter.add(
      "POST",
      teamMembersApi(":teamId"),
      handle(http.protect(saveMembership(true))),
    ),
    HttpRouter.add(
      "POST",
      acceptTeamInvitationApi(":invitationId"),
      handle(http.protect(accept)),
    ),
    HttpRouter.add(
      "DELETE",
      teamMemberApi(":teamId", ":accountId"),
      handle(http.protect(remove)),
    ),
  );
};
