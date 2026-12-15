import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import {
  redeemInvitationPath,
  usersPath,
} from "../account-invitation-contract.ts";
import {
  acceptTeamInvitationApi,
  teamApi,
  teamInvitationsApi,
  teamMembersApi,
  teamsApi,
} from "../teams-contract.ts";
import {
  workspaceApi,
  WorkspaceId,
  workspaceInvitationsApi,
  workspaceMembersApi,
  workspacesApi,
} from "../workspaces-contract.ts";
import { readItemPage } from "./item-sync.ts";
import {
  invitePilot,
  password,
  pilotPassword,
  screenPilotPasswords,
  setupWorker,
} from "./worker-test-fixture.ts";

const initialWorkspaces = (db: Database) =>
  db
    .query<{ account_id: string; workspace_id: string }, []>(
      "SELECT account_id, workspace_id FROM account_initial_workspaces ORDER BY account_id",
    )
    .all();

const accounts = (db: Database) =>
  db
    .query<{ id: string }, []>("SELECT id FROM accounts ORDER BY id")
    .all()
    .map(({ id }) => id);

it("upgrades the roster in place, keeps each Soup private, and accepts previous Worker writes", async () => {
  using db = new Database(":memory:");
  const fixture = await setupWorker(db, undefined, "workspaces");
  const { call, cookies, signIn, provision, env } = fixture;
  const owner = cookies(await signIn(password));
  const emails = [
    "owner-of-teams@example.net",
    "member@example.net",
    "pending@example.net",
  ];
  screenPilotPasswords();
  try {
    for (const email of emails)
      expect(
        (await call(usersPath, { email, newPassword: pilotPassword }, owner))
          .status,
      ).toBe(204);
  } finally {
    vi.unstubAllGlobals();
  }
  const [teamOwner, member, pending] = emails.map(
    (email) =>
      db
        .query<string, [string]>(
          "SELECT subject_id FROM oneapp_auth_identifiers WHERE namespace = 'email' AND value = ?",
        )
        .values(email)[0]![0]!,
  );
  const sessions = await Promise.all(
    emails.map(async (email) => cookies(await signIn(pilotPassword, email))),
  );
  const invite = await invitePilot(
    { ...fixture, session: owner },
    "account-invitation@example.net",
  );
  const [first, second, accepted, invitation] = Array.from({ length: 4 }, () =>
    crypto.randomUUID(),
  );
  db.exec(`
    INSERT INTO accounts (id, active, security_revision) VALUES ('disabled', 0, 'r');
    INSERT INTO chat_channels (id, owner_id, name) VALUES ('chat', 'owner', 'Chat');
    INSERT INTO teams (id, owner_id, name, name_revision) VALUES
      ('${first}', '${teamOwner}', 'Design', 3), ('${second}', '${teamOwner}', 'Delivery', 7);
    INSERT INTO team_memberships VALUES
      ('${first}', '${member}', '${accepted}', 41), ('${first}', '${pending}', '${invitation}', NULL);
  `);
  const accountIds = accounts(db);
  for (const account of accountIds) {
    const [link, tag] = [crypto.randomUUID(), crypto.randomUUID()];
    db.query("INSERT INTO links VALUES (?, ?, ?, 1)").run(
      link,
      account,
      `https://example.net/${account}`,
    );
    db.query("INSERT INTO tags VALUES (?, ?, 'Private', 'private')").run(
      account,
      tag,
    );
    db.query("INSERT INTO item_tags VALUES (?, ?, ?)").run(account, link, tag);
  }
  const readRows = (tables: string[]) =>
    tables.map((table) =>
      db.query(`SELECT * FROM ${table} ORDER BY 1, 2`).all(),
    );
  const soupTables = [
    "items",
    "item_changes",
    "tags",
    "item_tags",
    "item_relations",
    "item_edges",
    "links",
  ];
  const beforeSoup = readRows(soupTables);
  const beforeRosters = readRows([
    "teams",
    "team_memberships",
    "chat_channels",
  ]);

  await fixture.applyRemainingMigrations();
  expect(readRows(soupTables)).toEqual(beforeSoup);
  for (const account of accountIds) {
    const feed = await readItemPage(env.DB, account, 0);
    expect(feed.changes).toHaveLength(2);
    expect(feed.changes).toContainEqual(
      expect.objectContaining({
        value: expect.objectContaining({
          kind: "link",
          title: `https://example.net/${account}`,
        }),
      }),
    );
  }
  expect(
    db
      .query("SELECT * FROM teams WHERE id IN (?, ?) ORDER BY id")
      .all(first!, second!),
  ).toEqual(beforeRosters[0]);
  expect(readRows(["team_memberships", "chat_channels"])).toEqual(
    beforeRosters.slice(1),
  );
  const initial = initialWorkspaces(db);
  expect(initial.map(({ account_id }) => account_id)).toEqual(accountIds);
  expect(
    initial.every(({ workspace_id }) => Schema.is(WorkspaceId)(workspace_id)),
  ).toBe(true);
  expect(new Set(initial.map(({ workspace_id }) => workspace_id)).size).toBe(
    accountIds.length,
  );
  expect(
    initial.some(
      ({ workspace_id }) => workspace_id === first || workspace_id === second,
    ),
  ).toBe(false);
  expect(
    initial.some(({ account_id }) => account_id === invite.accountId),
  ).toBe(false);
  expect(
    db
      .query("SELECT * FROM workspace_items WHERE workspace_id IN (?, ?)")
      .all(first!, second!),
  ).toEqual([]);
  expect(
    db
      .query(
        `SELECT t.id FROM teams t JOIN account_initial_workspaces w ON w.workspace_id = t.id
    WHERE t.owner_id <> w.account_id`,
      )
      .all(),
  ).toEqual([]);

  const ownerWorkspace = initial.find(
    ({ account_id }) => account_id === teamOwner,
  )!.workspace_id;
  db.query("UPDATE teams SET name = ?, name_revision = 1 WHERE id = ?").run(
    "Renamed workspace",
    ownerWorkspace,
  );
  await provision({});
  db.exec(
    "INSERT INTO accounts (id, active, security_revision) VALUES ('owner', 1, 'r') ON CONFLICT (id) DO NOTHING",
  );
  expect(initialWorkspaces(db)).toEqual(initial);
  expect(
    db
      .query("SELECT name, name_revision FROM teams WHERE id = ?")
      .get(ownerWorkspace),
  ).toEqual({ name: "Renamed workspace", name_revision: 1 });

  const list = async (cookie: string) =>
    (await call(teamsApi, undefined, cookie)).json();
  expect(await list(sessions[0]!)).toEqual({
    teams: [
      { id: second, name: "Delivery", role: "owner" },
      { id: first, name: "Design", role: "owner" },
    ],
    invitations: [],
  });
  expect(await list(sessions[1]!)).toEqual({
    teams: [{ id: first, name: "Design", role: "member" }],
    invitations: [],
  });
  expect(await list(sessions[2]!)).toEqual({
    teams: [],
    invitations: [{ id: invitation, name: "Design" }],
  });
  expect((await call(teamApi(first!), undefined, sessions[2])).status).toBe(
    404,
  );
  expect(
    (await call(acceptTeamInvitationApi(invitation!), {}, sessions[1])).status,
  ).toBe(404);
  expect(
    (await call(acceptTeamInvitationApi(invitation!), {}, sessions[2])).status,
  ).toBe(204);
  expect(await list(sessions[2]!)).toEqual(await list(sessions[1]!));
  expect(
    db
      .query(
        "SELECT invitation_id, accepted_at FROM team_memberships WHERE account_id = ?",
      )
      .get(pending!),
  ).toMatchObject({
    invitation_id: invitation,
    accepted_at: expect.any(Number),
  });

  const canonicalList = await call(workspacesApi, undefined, sessions[0]);
  expect(await canonicalList.json()).toEqual({
    initialWorkspace: {
      id: ownerWorkspace,
      name: "Renamed workspace",
      role: "owner",
    },
    workspaces: (await list(sessions[0]!)).teams,
    invitations: [],
  });
  const detail = await call(
    workspaceApi(ownerWorkspace),
    undefined,
    sessions[0],
  );
  expect(await detail.json()).toMatchObject({
    id: ownerWorkspace,
    membershipOpen: false,
    revision: 1,
  });
  expect(
    (await call(workspaceApi(ownerWorkspace), undefined, sessions[1])).status,
  ).toBe(404);
  for (const path of [
    workspaceMembersApi(ownerWorkspace),
    workspaceInvitationsApi(ownerWorkspace),
  ])
    expect((await call(path, { email: emails[1] }, sessions[0])).status).toBe(
      403,
    );

  for (const path of [
    teamMembersApi(ownerWorkspace),
    teamInvitationsApi(ownerWorkspace),
  ])
    expect((await call(path, { email: emails[1] }, sessions[0])).status).toBe(
      404,
    );

  // These statements use the preceding Worker's table names and write shape.
  const overlapTeam = crypto.randomUUID();
  db.exec(`
    INSERT INTO accounts (id, active, security_revision) VALUES ('overlap', 1, 'r');
    INSERT INTO teams (id, name, owner_id) VALUES ('${overlapTeam}', 'Overlap', '${teamOwner}');
    UPDATE teams SET name = 'Renamed overlap', name_revision = name_revision + 1 WHERE id = '${overlapTeam}';
    INSERT INTO team_memberships VALUES ('${overlapTeam}', '${member}', '${crypto.randomUUID()}', 42);
  `);
  expect(
    initialWorkspaces(db).filter(({ account_id }) => account_id === "overlap"),
  ).toHaveLength(1);
  expect(
    await (await call(teamApi(overlapTeam), undefined, sessions[1])).json(),
  ).toMatchObject({
    name: "Renamed overlap",
    revision: 1,
    role: "member",
  });
  const oldMembershipWrite = db.query(`
    INSERT INTO team_memberships (team_id, account_id, invitation_id, accepted_at)
    VALUES (?, ?, ?, ?) ON CONFLICT (team_id, account_id) DO UPDATE SET accepted_at = excluded.accepted_at
  `);
  for (const acceptedAt of [null, 43])
    expect(() =>
      oldMembershipWrite.run(
        ownerWorkspace,
        member!,
        crypto.randomUUID(),
        acceptedAt,
      ),
    ).toThrow("Initial workspace membership is unavailable");
  expect(() =>
    db.transaction(() => {
      db.query(
        `INSERT INTO account_deletions (account_id, chat_recipients, mailboxes, mailbox_sockets)
      SELECT id, '[]', '[]', '[]' FROM accounts WHERE id = ? ON CONFLICT DO NOTHING`,
      ).run(teamOwner!);
      db.query("UPDATE teams SET owner_id = ? WHERE owner_id = ?").run(
        member!,
        teamOwner!,
      );
    })(),
  ).toThrow("Account owns a shared or populated workspace");
  expect(db.query("SELECT * FROM account_deletions").all()).toEqual([]);
  expect(
    db.query("SELECT owner_id FROM teams WHERE id = ?").get(first!),
  ).toEqual({ owner_id: teamOwner });
  expect(readRows(soupTables)).toEqual(beforeSoup);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
}, 15_000);

it("provisions an empty workspace for each fresh account, including redeemed invitations", async () => {
  using db = new Database(":memory:");
  const fixture = await setupWorker(db);
  const { call, cookies, signIn, provision } = fixture;
  const owner = cookies(await signIn(password));
  const initial = initialWorkspaces(db);
  expect(initial).toEqual([
    { account_id: "owner", workspace_id: expect.any(String) },
  ]);
  const invite = await invitePilot({ ...fixture, session: owner });
  expect(initialWorkspaces(db)).toEqual(initial);
  screenPilotPasswords();
  try {
    const direct = { email: "direct@example.net", newPassword: pilotPassword };
    expect((await call(usersPath, direct, owner)).status).toBe(204);
    expect((await call(usersPath, direct, owner)).status).toBe(409);
    const redemption = { secret: invite.secret, newPassword: pilotPassword };
    expect((await call(redeemInvitationPath, redemption)).status).toBe(204);
    expect((await call(redeemInvitationPath, redemption)).status).toBe(410);
  } finally {
    vi.unstubAllGlobals();
  }
  const all = initialWorkspaces(db);
  expect(all.map(({ account_id }) => account_id)).toEqual(accounts(db));
  expect(all).toHaveLength(3);
  expect(all).toContainEqual({
    account_id: invite.accountId,
    workspace_id: expect.any(String),
  });
  expect(all).toContainEqual(initial[0]);
  await provision({});
  expect(initialWorkspaces(db)).toEqual(all);
  expect(db.query("SELECT * FROM team_memberships").all()).toEqual([]);
  expect(db.query("SELECT * FROM workspace_items").all()).toEqual([]);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
}, 15_000);
