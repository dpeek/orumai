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
  InitialWorkspaceSharingConsent,
  initialWorkspaceSharingApi,
  InviteWorkspaceMember,
  RenameWorkspace,
  TransferWorkspace,
  transferWorkspaceApi,
  WorkspaceDetail,
  WorkspaceContentConsent,
  workspaceInvitationApi,
  WorkspaceId,
  WorkspaceList,
  workspaceInviteRecipientUnavailable,
  workspaceMembershipPaths,
  WorkspaceName,
  workspacesApi,
} from "../workspaces-contract.ts";
import { jsonError, privateHeaders } from "./api-response.ts";
import {
  itemSourcesChanged,
  type NotifyItemChange,
} from "../workspace-change-contract.ts";
import type { authHttp } from "./auth.ts";
import {
  activeWorkspaceActor,
  requireWorkspaceAccess,
  requireWorkspaceActor,
  resolveWorkspaceAccess,
  workspaceAccessGuard,
  WorkspaceNotFound,
} from "./workspace-access.ts";

const readBody = <A>(schema: Schema.Decoder<A>) =>
  HttpServerRequest.schemaBodyJson(schema).pipe(
    Effect.provideService(
      HttpServerRequest.MaxBodySize,
      ByteSize.kibibytes(16),
    ),
    Effect.option,
  );

const recipientUnavailable =
  "No active Orumai account uses that sign-in email.";
const noContent = () =>
  HttpServerResponse.empty({ status: 204, headers: privateHeaders });

const membershipRoutes = (
  http: ReturnType<typeof authHttp>,
  db: D1Database,
  base: typeof workspacesApi | typeof teamsApi,
  notify: NotifyItemChange,
) => {
  const legacy = base === teamsApi;
  const paths = workspaceMembershipPaths(base);
  const noun = legacy ? "team" : "workspace";
  const ownerRequired = () =>
    jsonError(403, `Only the ${noun} owner can manage members.`);
  const invalidName = () => jsonError(400, `Enter a ${noun} name.`);
  const renameDenied = () =>
    jsonError(403, `Only the ${noun} owner can rename this ${noun}.`);
  const membershipClosed = () =>
    legacy
      ? Effect.fail(new WorkspaceNotFound())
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
        if (tag === "HookDenied" || tag === "WorkspaceAccountMismatch")
          return jsonError(403, "Request not allowed.");
        if (tag === "WorkspaceNotFound")
          return jsonError(
            404,
            legacy ? "Team not found." : "Workspace not found.",
          );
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
    const actor = yield* requireWorkspaceActor;
    const active = activeWorkspaceActor(actor);
    const initial = legacy
      ? null
      : yield* resolveWorkspaceAccess(db, actor, null, "metadata").pipe(
          Effect.map(({ workspace: { id, name, role } }) => ({
            id,
            name,
            role,
          })),
          Effect.catchTag("WorkspaceNotFound", () => Effect.succeed(null)),
        );
    const { results } = yield* Effect.tryPromise(() =>
      db
        .prepare(
          `
        WITH actor AS (${active.sql})
        SELECT t.id AS id, t.name AS name, 'owner' AS role, NULL AS invitationId, 0 AS sharesContent
        FROM teams t JOIN actor a ON a.id = t.owner_id
        WHERE NOT EXISTS (
          SELECT 1 FROM account_initial_workspaces w WHERE w.workspace_id = t.id
        )
        UNION ALL
        SELECT t.id, t.name, 'member', CASE WHEN m.accepted_at IS NULL THEN m.invitation_id END,
          EXISTS (SELECT 1 FROM workspace_item_readers r WHERE r.workspace_id=t.id AND r.account_id=m.account_id AND r.can_edit=1)
        FROM team_memberships m JOIN teams t ON t.id = m.team_id
        JOIN actor a ON a.id = m.account_id
        WHERE NOT EXISTS (
          SELECT 1 FROM account_initial_workspaces w WHERE w.workspace_id = t.id
        )
        ORDER BY name COLLATE NOCASE, id
      `,
        )
        .bind(...active.bindings)
        .all<{
          id: string;
          name: string;
          role: "owner" | "member";
          invitationId: string | null;
          sharesContent: number;
        }>(),
    );
    const workspaces: (typeof WorkspaceList.Type.workspaces)[number][] = [];
    const invitations: (typeof WorkspaceList.Type.invitations)[number][] = [];
    for (const { id, name, role, invitationId, sharesContent } of results) {
      if (invitationId === null) workspaces.push({ id, name, role });
      else
        invitations.push({
          id: invitationId,
          name,
          ...(!legacy && sharesContent ? { sharesContent: true } : {}),
        });
    }
    const options = { headers: privateHeaders };
    return legacy
      ? yield* HttpServerResponse.schemaJson(TeamList)(
          { teams: workspaces, invitations },
          options,
        )
      : yield* HttpServerResponse.schemaJson(WorkspaceList)(
          { initialWorkspace: initial, workspaces, invitations },
          options,
        );
  });

  const create = Effect.gen(function* () {
    const actor = yield* requireWorkspaceActor;
    const body = yield* readBody(CreateWorkspace);
    if (body._tag === "None") return yield* invalidName();
    const active = activeWorkspaceActor(actor);
    const saved = yield* Effect.tryPromise(() =>
      db
        .prepare(
          `INSERT INTO teams (id, name, owner_id)
          SELECT ?, ?, id FROM (${active.sql}) RETURNING id`,
        )
        .bind(crypto.randomUUID(), body.value.name, ...active.bindings)
        .first(),
    );
    if (!saved) return yield* jsonError(401, "Sign in required.");
    notify(actor.accountId, itemSourcesChanged);
    return HttpServerResponse.empty({ status: 201, headers: privateHeaders });
  });

  const accessWorkspace = (operation: "metadata" | "manage") =>
    Effect.gen(function* () {
      const { workspaceId } = yield* HttpRouter.params;
      // Route patterns require an ID. Never treat a missing parameter as unscoped.
      if (workspaceId === undefined) return yield* new WorkspaceNotFound();
      const access = yield* requireWorkspaceAccess(db, operation, workspaceId);
      if (legacy && !access.workspace.membershipOpen)
        return yield* new WorkspaceNotFound();
      return access;
    });

  const detail = Effect.gen(function* () {
    const { context, workspace } = yield* accessWorkspace("metadata");
    const members: (typeof WorkspaceDetail.Type.members)[number][] = [];
    const invitations: (typeof WorkspaceDetail.Type.invitations)[number][] = [];
    if (workspace.role === "owner") {
      const guard = workspaceAccessGuard(context, "manage");
      const { results } = yield* Effect.tryPromise(() =>
        db
          .prepare(
            `
          SELECT r.accountId, r.invitationId, r.acceptedAt, i.value AS email, a.active
          FROM (
            SELECT owner_id AS accountId, NULL AS invitationId, NULL AS acceptedAt
            FROM teams WHERE id = ?1
            UNION ALL
            SELECT account_id, invitation_id, accepted_at
            FROM team_memberships WHERE team_id = ?1
          ) r
          JOIN accounts a ON a.id = r.accountId
          LEFT JOIN oneapp_auth_identifiers i
            ON i.subject_id = r.accountId AND i.namespace = 'email' AND i.active = 1
          WHERE ${guard.sql}
          ORDER BY r.invitationId IS NOT NULL, i.value, r.accountId
        `,
          )
          .bind(context.workspaceId, ...guard.bindings)
          .all<{
            accountId: string;
            invitationId: string | null;
            acceptedAt: number | null;
            email: string | null;
            active: number;
          }>(),
      );
      if (!results.length) return yield* new WorkspaceNotFound();
      for (const {
        accountId,
        invitationId,
        acceptedAt,
        email,
        active,
      } of results) {
        if (invitationId === null)
          members.push({ accountId, email, role: "owner" });
        else if (acceptedAt !== null)
          members.push({
            accountId,
            email,
            role: "member",
            ...(legacy ? {} : { active: Boolean(active) }),
          });
        else invitations.push({ id: invitationId, email });
      }
    }
    const sharing = legacy
      ? null
      : yield* Effect.tryPromise(() =>
          db
            .prepare(
              `SELECT t.id, t.name FROM initial_workspace_sharing s
              JOIN teams t ON t.id = s.shared_workspace_id
              WHERE s.private_workspace_id = ?1 OR s.shared_workspace_id = ?1`,
            )
            .bind(context.workspaceId)
            .first<{ id: string; name: string }>(),
        );
    const response = {
      ...workspace,
      members,
      invitations,
      ...(sharing?.id === context.workspaceId
        ? { initialWorkspaceArea: true as const }
        : sharing
          ? { sharedArea: { ...sharing, role: "owner" as const } }
          : {}),
      ...(!legacy && !workspace.membershipOpen
        ? {
            privateItemCount: yield* Effect.tryPromise(async () =>
              (await db
                .prepare("SELECT count(*) AS count FROM workspace_items WHERE workspace_id = ?")
                .bind(context.workspaceId)
                .first<number>("count")) ?? 0,
            ),
          }
        : {}),
    };
    const options = { headers: privateHeaders };
    return legacy
      ? yield* HttpServerResponse.schemaJson(TeamDetail)(response, options)
      : yield* HttpServerResponse.schemaJson(WorkspaceDetail)(
          response,
          options,
        );
  });

  const enableInitialSharing = Effect.gen(function* () {
    const { context, workspace, allowed } = yield* accessWorkspace("manage");
    if (!allowed) return yield* ownerRequired();
    if (workspace.membershipOpen) return yield* new WorkspaceNotFound();
    const body = yield* readBody(InitialWorkspaceSharingConsent);
    if (body._tag === "None")
      return yield* jsonError(
        400,
        "Name the shared area and confirm how private capture works.",
      );

    // Keep all account data and capture mirrors in the immutable initial
    // mapping. Only this empty workspace can receive collaborative grants.
    const { workspaceId, actor } = context;
    const sharedId = crypto.randomUUID();
    const guard = workspaceAccessGuard(context, "manage");
    const [, linked] = yield* Effect.tryPromise(() =>
      db.batch([
        db
          .prepare(
            `INSERT INTO teams (id, name, owner_id)
            SELECT ?, ?, ? WHERE ${guard.sql}
              AND EXISTS (SELECT 1 FROM account_initial_workspaces WHERE workspace_id = ?)
              AND NOT EXISTS (SELECT 1 FROM initial_workspace_sharing WHERE private_workspace_id = ?)`,
          )
          .bind(
            sharedId,
            body.value.name,
            actor.accountId,
            ...guard.bindings,
            workspaceId,
            workspaceId,
          ),
        db
          .prepare(
            `INSERT INTO initial_workspace_sharing (private_workspace_id, shared_workspace_id)
            SELECT ?, ? WHERE changes() = 1 RETURNING shared_workspace_id`,
          )
          .bind(workspaceId, sharedId),
      ]),
    );
    if (!linked?.results.length)
      return yield* jsonError(
        409,
        "The initial workspace changed. Refresh to review its shared area.",
      );
    notify(actor.accountId, itemSourcesChanged);
    return HttpServerResponse.empty({ status: 201, headers: privateHeaders });
  });

  const rename = Effect.gen(function* () {
    const { context, allowed } = yield* accessWorkspace("manage");
    if (!allowed) return yield* renameDenied();
    const body = yield* readBody(RenameWorkspace);
    if (body._tag === "None") return yield* invalidName();
    const { name, revision } = body.value;
    const guard = workspaceAccessGuard(context, "manage");
    const saved = yield* Effect.tryPromise(() =>
      db
        .prepare(
          `UPDATE teams SET name = ?, name_revision = name_revision + 1
          WHERE id = ? AND name_revision = ? AND ${guard.sql}
          RETURNING name, name_revision AS revision`,
        )
        .bind(name, context.workspaceId, revision, ...guard.bindings)
        .first<typeof WorkspaceName.Type>(),
    );
    if (saved)
      return yield* HttpServerResponse.schemaJson(WorkspaceName)(saved, {
        headers: privateHeaders,
      });
    if (!(yield* accessWorkspace("manage")).allowed)
      return yield* renameDenied();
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
      const { context, workspace, allowed } = yield* accessWorkspace("manage");
      if (!allowed) return yield* ownerRequired();
      if (!workspace.membershipOpen) return yield* membershipClosed();
      const body = yield* readBody(
        direct ? AddWorkspaceMember : InviteWorkspaceMember,
      );
      if (body._tag === "None")
        return yield* jsonError(400, "Enter a valid email address.");
      const { email } = body.value;
      const share = !legacy && body.value.confirmSharedContent === true;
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
      if (recipient.id === context.actor.accountId)
        return yield* jsonError(409, `You already own this ${noun}.`);

      // The grant and the roster change commit together. Pending grants are
      // invisible until the recipient accepts with the content warning.
      const guard = workspaceAccessGuard(context, "manage");
      const alreadyGranted = `EXISTS (SELECT 1 FROM workspace_item_readers r
        WHERE r.workspace_id = team_memberships.team_id AND r.account_id = team_memberships.account_id)`;
      const [membership] = yield* Effect.tryPromise(() =>
        db.batch([
          db
            .prepare(
              `
          WITH consent AS (SELECT ?6 AS approved)
          INSERT INTO team_memberships (team_id, account_id, invitation_id, accepted_at)
          SELECT t.id, a.id, ?1, ?2 FROM teams t
          JOIN accounts a ON a.id = ?3 AND a.active = 1
          JOIN oneapp_auth_identifiers i ON i.subject_id = a.id
          WHERE t.id = ?4 AND i.namespace = 'email' AND i.value = ?5 AND i.active = 1
            AND ${guard.sql}
            AND NOT EXISTS (SELECT 1 FROM account_initial_workspaces w WHERE w.workspace_id = t.id)
          ON CONFLICT (team_id, account_id) DO UPDATE
          SET accepted_at = coalesce(team_memberships.accepted_at, excluded.accepted_at)
          WHERE (excluded.accepted_at IS NOT NULL AND team_memberships.accepted_at IS NULL
            AND ((SELECT approved FROM consent) OR NOT ${alreadyGranted}))
            OR ((SELECT approved FROM consent)
              AND (excluded.accepted_at IS NOT NULL OR team_memberships.accepted_at IS NULL)
              AND NOT EXISTS (
              SELECT 1 FROM workspace_item_readers r WHERE r.workspace_id = team_memberships.team_id
                AND r.account_id = team_memberships.account_id AND r.can_edit = 1
            ))
          RETURNING account_id
        `,
            )
            .bind(
              crypto.randomUUID(),
              direct ? Date.now() : null,
              recipient.id,
              context.workspaceId,
              email,
              Number(share),
              ...guard.bindings,
            ),
          db
            .prepare(
              `INSERT INTO workspace_item_readers (workspace_id, account_id, can_edit)
            SELECT ?, ?, 1 WHERE changes() = 1 AND ?
            ON CONFLICT (workspace_id, account_id) DO UPDATE SET can_edit = 1, revision = excluded.revision`,
            )
            .bind(context.workspaceId, recipient.id, Number(share)),
        ]),
      );
      if (membership!.results.length) {
        notify(recipient.id, itemSourcesChanged);
        return HttpServerResponse.empty({
          status: 201,
          headers: privateHeaders,
        });
      }
      const current = yield* accessWorkspace("manage");
      if (!current.allowed) return yield* ownerRequired();
      if (!current.workspace.membershipOpen) return yield* membershipClosed();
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
    const actor = yield* requireWorkspaceActor;
    const { invitationId } = yield* HttpRouter.params;
    if (!Schema.is(WorkspaceId)(invitationId))
      return yield* jsonError(404, "Invitation not found.");
    const body = legacy ? null : yield* readBody(WorkspaceContentConsent);
    const acknowledged = body?._tag === "Some";
    const active = activeWorkspaceActor(actor);
    const grant = `SELECT r.revision FROM workspace_item_readers r
      WHERE r.workspace_id = team_memberships.team_id AND r.account_id = team_memberships.account_id AND r.can_edit = 1`;
    const invitation = yield* Effect.tryPromise(() =>
      db
        .prepare(
          `SELECT (${grant}) AS revision FROM team_memberships
        WHERE invitation_id = ? AND account_id = ? AND EXISTS (${active.sql})`,
        )
        .bind(invitationId, actor.accountId, ...active.bindings)
        .first<{ revision: string | null }>(),
    );
    if (!invitation) return yield* jsonError(404, "Invitation not found.");
    if (invitation.revision && !acknowledged)
      return yield* jsonError(
        409,
        "Review the workspace content warning in Settings before accepting.",
      );

    // Accepting rotates a retained pending grant. Pin the grant revision so a
    // delayed acceptance cannot restore access after rollback or removal.
    const [accepted] = yield* Effect.tryPromise(() =>
      db.batch<{ ownerId: string }>([
        db
          .prepare(
            `
        UPDATE team_memberships SET accepted_at = COALESCE(accepted_at, ?1)
        WHERE invitation_id = ?2 AND account_id = ?3
          AND EXISTS (${active.sql})
          AND NOT EXISTS (
            SELECT 1 FROM account_initial_workspaces w WHERE w.workspace_id = team_memberships.team_id
          )
          AND (${grant}) IS ?
        RETURNING (SELECT owner_id FROM teams WHERE id = team_memberships.team_id) AS ownerId
      `,
          )
          .bind(
            Date.now(),
            invitationId,
            actor.accountId,
            ...active.bindings,
            invitation.revision,
          ),
        db
          .prepare(
            `INSERT INTO workspace_item_readers (workspace_id, account_id, can_edit)
          SELECT team_id, account_id, 1 FROM team_memberships
          WHERE changes() = 1 AND invitation_id = ? AND account_id = ? AND ?
          ON CONFLICT DO NOTHING`,
          )
          .bind(
            invitationId,
            actor.accountId,
            Number(invitation.revision !== null),
          ),
      ]),
    );
    const ownerId = accepted!.results[0]?.ownerId;
    if (typeof ownerId !== "string")
      return yield* jsonError(404, "Invitation not found.");
    notify(ownerId, itemSourcesChanged);
    notify(actor.accountId, itemSourcesChanged);
    return noContent();
  });

  const cancelInvitation = Effect.gen(function* () {
    const { context, allowed } = yield* accessWorkspace("manage");
    if (!allowed) return yield* ownerRequired();
    const { invitationId } = yield* HttpRouter.params;
    if (!Schema.is(WorkspaceId)(invitationId))
      return yield* jsonError(404, "Invitation not found.");
    const guard = workspaceAccessGuard(context, "manage");
    // The delete trigger revokes the pending grant. A stale cancel must
    // never remove an accepted membership or a replacement invitation.
    const removed = yield* Effect.tryPromise(() =>
      db
        .prepare(
          `DELETE FROM team_memberships WHERE team_id=?1 AND invitation_id=?2
       AND accepted_at IS NULL AND ${guard.sql} RETURNING account_id AS accountId`,
        )
        .bind(context.workspaceId, invitationId, ...guard.bindings)
        .first<{ accountId: string }>(),
    );
    if (!removed)
      return yield* jsonError(
        409,
        "This invitation is no longer pending. Refresh the workspace.",
      );
    notify(removed.accountId, itemSourcesChanged);
    notify(context.actor.accountId, itemSourcesChanged);
    return noContent();
  });

  const transfer = Effect.gen(function* () {
    const { context, workspace, allowed } = yield* accessWorkspace("manage");
    if (!allowed)
      return yield* jsonError(
        403,
        "Only the workspace owner can transfer ownership.",
      );
    if (!workspace.membershipOpen)
      return yield* jsonError(
        409,
        "Your initial workspace is private and cannot be transferred.",
      );
    const body = yield* readBody(TransferWorkspace);
    if (body._tag === "None")
      return yield* jsonError(400, "Confirm a workspace and recipient.");

    const { workspaceId, actor } = context;
    const { accountId, email, revision, confirmSharedContent } = body.value;
    const guard = workspaceAccessGuard(context, "manage");
    // D1 batches are transactions. Each changes() refers to the preceding
    // statement in this batch. Keep the former owner's reader grant by
    // accepting their membership before the owner-change trigger runs.
    const [, updated] = yield* Effect.tryPromise(() =>
      db.batch([
        db
          .prepare(
            `INSERT INTO team_memberships (team_id, account_id, invitation_id, accepted_at)
           SELECT ?1, ?2, ?3, ?4
           WHERE ?2 <> ?5
             AND NOT EXISTS (SELECT 1 FROM account_initial_workspaces WHERE workspace_id = ?1)
             AND NOT EXISTS (SELECT 1 FROM initial_workspace_sharing WHERE shared_workspace_id = ?1)
             AND EXISTS (SELECT 1 FROM teams WHERE id = ?1 AND name_revision = ?6)
             AND EXISTS (
               SELECT 1 FROM team_memberships m JOIN accounts a ON a.id = m.account_id
               JOIN oneapp_auth_identifiers i ON i.subject_id = a.id
               WHERE m.team_id = ?1 AND m.account_id = ?5 AND m.accepted_at IS NOT NULL
                 AND a.active = 1 AND i.active = 1 AND i.namespace = 'email' AND i.value = ?7
             )
             AND (?8 OR NOT EXISTS (SELECT 1 FROM workspace_items WHERE workspace_id = ?1)
               OR EXISTS (SELECT 1 FROM workspace_item_readers
                  WHERE workspace_id = ?1 AND account_id = ?5 AND can_edit = 1))
             AND ${guard.sql}
           ON CONFLICT (team_id, account_id) DO UPDATE
           SET accepted_at = coalesce(team_memberships.accepted_at, excluded.accepted_at)`,
          )
          .bind(
            workspaceId,
            actor.accountId,
            crypto.randomUUID(),
            Date.now(),
            accountId,
            revision,
            email,
            Number(confirmSharedContent === true),
            ...guard.bindings,
          ),
        db
          .prepare(
            `UPDATE teams SET owner_id = ?, name_revision = name_revision + 1
           WHERE id = ? AND changes() = 1 RETURNING id`,
          )
          .bind(accountId, workspaceId),
        db
          .prepare(
            `UPDATE workspace_item_readers SET can_edit = 1
             WHERE workspace_id = ? AND account_id = ? AND ? AND changes() = 1`,
          )
          .bind(
            workspaceId,
            actor.accountId,
            Number(confirmSharedContent === true),
          ),
      ]),
    );
    if (!updated?.results.length)
      return yield* jsonError(
        409,
        "Workspace ownership or the recipient changed. Review the current members and try again.",
      );
    for (const recipient of [actor.accountId, accountId])
      notify(recipient, { type: "items.access-changed", workspaceId });
    return noContent();
  });

  const remove = (leaving: boolean) =>
    Effect.gen(function* () {
      const operation = leaving ? "metadata" : "manage";
      const { context, workspace, allowed } = yield* accessWorkspace(operation);
      const params = yield* HttpRouter.params;
      const accountId = leaving ? context.actor.accountId : params.accountId;
      if (!accountId) return yield* jsonError(404, "Member not found.");
      if (!allowed) return yield* ownerRequired();
      if (leaving && workspace.role === "owner")
        return yield* jsonError(
          409,
          "Transfer ownership before leaving this workspace.",
        );
      if (
        !leaving &&
        workspace.role === "owner" &&
        accountId === context.actor.accountId
      )
        return yield* jsonError(
          409,
          "Transfer ownership before removing the workspace owner.",
        );
      const guard = workspaceAccessGuard(context, operation);
      const removed = yield* Effect.tryPromise(() =>
        db
          .prepare(
            `DELETE FROM team_memberships
             WHERE team_id = ?1 AND account_id = ?2 AND accepted_at IS NOT NULL
               AND ${guard.sql}
               AND NOT EXISTS (SELECT 1 FROM teams WHERE id = ?1 AND owner_id = ?2)
             RETURNING (SELECT owner_id FROM teams WHERE id = ?1) AS ownerId`,
          )
          .bind(context.workspaceId, accountId, ...guard.bindings)
          .first<{ ownerId: string }>(),
      );
      if (!removed) return yield* jsonError(404, "Member not found.");
      notify(accountId, {
        type: "items.access-changed",
        workspaceId: context.workspaceId,
      });
      notify(removed.ownerId, itemSourcesChanged);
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
      handle(http.protect(remove(false))),
    ),
    HttpRouter.add(
      "DELETE",
      paths.leave(":workspaceId"),
      handle(http.protect(remove(true))),
    ),
    ...(legacy
      ? []
      : [
          HttpRouter.add(
            "POST",
            initialWorkspaceSharingApi(":workspaceId"),
            handle(http.protect(enableInitialSharing)),
          ),
          HttpRouter.add(
            "DELETE",
            workspaceInvitationApi(":workspaceId", ":invitationId"),
            handle(http.protect(cancelInvitation)),
          ),
          HttpRouter.add(
            "POST",
            transferWorkspaceApi(":workspaceId"),
            handle(http.protect(transfer)),
          ),
        ]),
  );
};

export const workspaceMembershipRoutes = (
  http: ReturnType<typeof authHttp>,
  db: D1Database,
  notify: NotifyItemChange,
) =>
  Layer.merge(
    membershipRoutes(http, db, workspacesApi, notify),
    membershipRoutes(http, db, teamsApi, notify),
  );
