import { Database } from "bun:sqlite";
import { ConfigProvider, Effect, Schema } from "effect";
import type { Miniflare } from "miniflare";
import { randomBytes } from "node:crypto";
import { chmod, copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import {
  itemRelationApi,
  itemRelationsApi,
} from "../apps/web/src/item-relations-contract.ts";
import {
  itemChangesApi,
  ItemPage,
  itemReadHeaders,
  itemsAccountHeader,
} from "../apps/web/src/item-sync-contract.ts";
import {
  SavedView,
  type SavedViewDefinition,
  asTaskView,
  savedViewsApi,
  taskViewDefinition,
} from "../apps/web/src/saved-views-contract.ts";
import { testD1Database } from "../apps/web/src/server/d1-test-adapter.ts";
import { ensureDefaultMailbox } from "../apps/web/src/server/mailbox.ts";
import {
  ensureFixtureAccount,
  ensureOwner,
} from "../apps/web/src/server/provision-owner.ts";
import {
  taskAttachmentApi,
  taskAttachmentObjectKey,
} from "../apps/web/src/task-attachment-contract.ts";
import {
  revisionedTaskViewsApi,
  taskViewsApi,
  TaskViews,
} from "../apps/web/src/task-views-contract.ts";
import { emptyFilters } from "../apps/web/src/tasks-filters.ts";
import { auditSoup, runSoupAudit } from "./audit-soup.ts";
import { fileDigest, objectFile, restoreSnapshot } from "./backup/snapshot.ts";
import {
  archiveSoupWorkspaceFixture,
  soupFixture as fixture,
  upgradeSoupWorkspaceFixture,
  writeSoupWorkspaceFixture,
} from "./fixtures/soup-workspaces.ts";
import {
  bindingEvidence,
  bucketBindings,
  buildWorker,
  command,
  commit,
  RehearsalError,
  rollbackRevision,
  withWorker,
} from "./saved-view-worker-runtime.ts";

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new RehearsalError(message);
}
function same(actual: unknown, expected: unknown, message: string) {
  check(isDeepStrictEqual(actual, expected), message);
}
async function status(response: Response, expected: number, label: string) {
  if (response.status !== expected) {
    await response.body?.cancel();
    throw new RehearsalError(
      `${label} returned HTTP ${response.status}, expected ${expected}.`,
    );
  }
  return response;
}

type Login = { email: string; password: string; account: string };
async function signIn(origin: string, login: Login) {
  const headers = {
    origin,
    "content-type": "application/json",
    "x-effect-auth-csrf": "1",
    ...itemReadHeaders,
  };
  const request = (path: string, init?: RequestInit) =>
    fetch(new URL(path, origin), {
      ...init,
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
  const response = await status(
    await request("/api/auth/signIn", {
      method: "POST",
      headers,
      body: JSON.stringify({
        payload: { email: login.email, password: login.password },
      }),
    }),
    200,
    "Synthetic sign-in",
  );
  const cookie = response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  await response.body?.cancel();
  check(cookie, "Synthetic sign-in issued no cookie.");
  const call = (
    path: string,
    method = "GET",
    body?: object,
    account = login.account,
  ) =>
    request(path, {
      method,
      headers: { ...headers, cookie, [itemsAccountHeader]: account },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const json = async (path: string, body?: object) =>
    (
      await status(
        await call(path, body ? "POST" : "GET", body),
        200,
        path.split("?")[0]!,
      )
    ).json();
  return {
    call,
    async expectStatus(
      expected: number,
      label: string,
      path: string,
      method?: string,
      body?: object,
      account?: string,
    ) {
      const response = await status(
        await call(path, method, body, account),
        expected,
        label,
      );
      await response.body?.cancel();
    },
    async relatedIds(id: string) {
      const related = (await json(itemRelationsApi(id))) as { id: string }[];
      return related.map((item) => item.id);
    },
    legacyViews: async () =>
      Schema.decodeUnknownSync(TaskViews)(await json(taskViewsApi)),
    taskViews: async () =>
      Schema.decodeUnknownSync(Schema.Array(SavedView))(
        await json(revisionedTaskViewsApi),
      ),
    page: async (version = 0) => {
      const page = Schema.decodeUnknownSync(ItemPage)(
        await json(`${itemChangesApi}?after=${version}`),
      );
      check(!page.more, "Synthetic feed exceeded one page.");
      return page;
    },
    write: async (input: object, path = savedViewsApi) =>
      Schema.decodeUnknownSync(SavedView)(await json(path, input)),
    legacyWrite: (input: object) => json(taskViewsApi, input),
  };
}

const definitions = {
  files: {
    source: "files",
    query: { category: "document", tagFilter: null },
    sort: "updated",
    layout: "table",
    grouped: true,
    columns: ["name"],
  },
  search: {
    source: "search",
    query: { query: "", type: "all", tagIds: [] },
    sort: "title",
    layout: "list",
    grouped: false,
    columns: ["title"],
  },
} as const satisfies Record<string, SavedViewDefinition>;

const hasView = (page: ItemPage, saved: SavedView) =>
  page.changes.some(
    (change) =>
      change.kind === "item" &&
      change.id === saved.id &&
      change.value?.kind === "view" &&
      isDeepStrictEqual(change.value.view, saved),
  );

const digest = (path: string) => fileDigest(Bun.file(path).stream());
const secret = () => randomBytes(32).toString("base64url");

async function databaseFile(storage: string) {
  const candidates = (
    await readdir(join(storage, "d1"), { recursive: true })
  ).filter((file) => /(?:^|\/)[a-f0-9]{64}\.sqlite$/.test(file));
  check(
    candidates.length === 1,
    "Could not identify the one isolated D1 backing file.",
  );
  return join(storage, "d1", candidates[0]!);
}

const mirrorSchema = (path: string) => {
  using db = new Database(path, { readonly: true });
  return db
    .query<{ name: string; sql: string }, []>(
      `
    SELECT name, sql FROM sqlite_schema
    WHERE name = 'task_views' OR (type = 'trigger' AND instr(sql, 'task_views') > 0)
    ORDER BY name
  `,
    )
    .all();
};

async function rehearse(directory: string, currentRef: string) {
  const startedAt = new Date().toISOString();
  const passed: string[] = [];
  const unverified = ["Production D1 and R2 restore"];
  const unavailable: { path: string; status: number }[] = [];
  const builds: Record<string, { revision: string; bundle?: string }> = {};
  const phase = (label: string) => {
    active = label;
  };
  const pass = (label: string) => {
    passed.push(label);
  };
  const source = join(directory, "fixture");
  const parity = join(directory, "restored");
  const parityDB = join(parity, "database.sqlite");
  const storage = join(directory, "bindings");
  const baseline = join(directory, "baseline.json");
  const key = join(source, "audit.key");
  let active = "Prerequisites";
  let migration: string | undefined;
  let d1: string | undefined;
  let parityDigest: Awaited<ReturnType<typeof digest>> | undefined;
  let baselineDigest: Awaited<ReturnType<typeof digest>> | undefined;
  let originalSchema: ReturnType<typeof mirrorSchema> | undefined;
  let initialSoup: ReturnType<typeof auditSoup> | undefined;
  let views: ReturnType<typeof auditSoup>["views"] | undefined;
  let auditCodes: { soup: number; workspace: number } | undefined;
  let failure: string | undefined;
  const finalCheckFailures: string[] = [];
  const workspaceAudit = (path: string, compare = false) =>
    runSoupAudit([
      "--workspaces",
      path,
      "--key-file",
      key,
      ...(compare ? ["--compare", baseline] : []),
    ]);

  try {
    for (const tool of ["sqlite3", "age", "age-keygen"])
      check(Bun.which(tool), `Missing archive tool ${tool}.`);
    phase("Current Worker bundle");
    const currentRevision = commit(currentRef);
    builds.current = { revision: currentRevision };
    const currentSource = join(directory, "current");
    const current = await buildWorker(currentSource, currentRevision);
    builds.current.bundle = current.hash;
    const migrationFiles = (root: string) =>
      [...new Bun.Glob("*/migration.sql").scanSync({ cwd: root })].sort();
    const migrations = migrationFiles(join(currentSource, "apps/web/drizzle"));
    same(
      migrationFiles(
        fileURLToPath(new URL("../apps/web/drizzle/", import.meta.url)),
      ),
      migrations,
      "Checkout migrations differ from the current Worker source.",
    );
    command([
      "git",
      "diff",
      "--quiet",
      currentRevision,
      "--",
      "apps/web/drizzle",
    ]);
    const latestMigration = migrations.at(-1);
    check(latestMigration, "Current Worker source contains no migrations.");
    migration = dirname(latestMigration);

    phase("Rollback Worker bundle");
    const legacyRevision = commit(rollbackRevision);
    builds.rollback = { revision: legacyRevision };
    const legacyStore = command([
      "git",
      "show",
      `${legacyRevision}:apps/web/src/server/task-views-store.ts`,
    ]);
    check(
      legacyStore.includes("FROM task_views") &&
        legacyStore.includes("UPDATE task_views"),
      "Rollback source must read and write the legacy mirror.",
    );
    const rollback = await buildWorker(
      join(directory, "rollback"),
      legacyRevision,
    );
    builds.rollback.bundle = rollback.hash;

    phase("Synthetic archive restore and immutable baseline");
    const reservation = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(null, { status: 503 }),
    });
    const origin = `http://127.0.0.1:${reservation.port}`;
    await reservation.stop(true);
    const settings = {
      APP_ORIGIN: origin,
      AUTH_SECRET: secret(),
      MCP_OAUTH_SECRET: secret(),
    };
    const owner = {
      account: fixture.owner,
      email: "owner@rehearsal.invalid",
      password: secret(),
    };
    const member = {
      account: "",
      email: "member@rehearsal.invalid",
      password: secret(),
    };
    const provision = ConfigProvider.fromEnvRecord({
      AUTH_SECRET: settings.AUTH_SECRET,
      OWNER_EMAIL: owner.email,
      OWNER_PASSWORD: owner.password,
    });
    const objects = await writeSoupWorkspaceFixture(source, {
      provisionOwner: async (sqlite) => {
        const db = testD1Database(sqlite);
        await Effect.runPromise(
          ensureOwner(db).pipe(
            Effect.provideService(ConfigProvider.ConfigProvider, provision),
          ),
        );
      },
    });
    const sourceDB = join(source, "database.sqlite");
    {
      using sqlite = new Database(sourceDB);
      sqlite.exec("PRAGMA foreign_keys = ON");
      await upgradeSoupWorkspaceFixture(sqlite);
      const db = testD1Database(sqlite);
      await Effect.runPromise(
        ensureFixtureAccount(db, member).pipe(
          Effect.provideService(ConfigProvider.ConfigProvider, provision),
        ),
      );
      const account = await db
        .prepare(
          "SELECT subject_id FROM oneapp_auth_identifiers WHERE value = ? AND active = 1",
        )
        .bind(member.email)
        .first<string>("subject_id");
      check(
        account && account !== owner.account,
        "Regular fixture account missing.",
      );
      member.account = account;
      await ensureDefaultMailbox(db);
    }
    const identity = join(directory, "identity");
    command(["age-keygen", "-o", identity]);
    await archiveSoupWorkspaceFixture(
      source,
      objects,
      command(["age-keygen", "-y", identity]),
    );
    const report = await workspaceAudit(sourceDB);
    check(report.code === 0, "Source failed workspace parity audit.");
    await Bun.write(baseline, report.output);
    await chmod(baseline, 0o400);
    baselineDigest = await digest(baseline);
    const manifest = await restoreSnapshot(
      join(source, "archive"),
      identity,
      parity,
    );
    check(
      manifest.objects.FILE_UPLOADS.length === 9,
      "Expected nine archived objects.",
    );
    await chmod(parityDB, 0o400);
    parityDigest = await digest(parityDB);
    originalSchema = mirrorSchema(parityDB);
    for (const name of [
      "task_views",
      "task_views_account_required",
      "legacy_task_views_insert",
      "legacy_task_views_update",
      "legacy_task_views_delete",
      "saved_views_legacy_insert",
      "saved_views_legacy_update",
      "saved_views_legacy_delete",
      "view_items_legacy_title",
    ])
      check(
        originalSchema.some((entry) => entry.name === name),
        "Restored mirror table or triggers missing.",
      );
    check(
      (await workspaceAudit(parityDB, true)).code === 0,
      "Restored database failed keyed parity.",
    );
    {
      using baselineDB = new Database(parityDB, { readonly: true });
      initialSoup = auditSoup(baselineDB);
    }
    pass(
      "SQLite integrity, foreign keys, object references, 9 archive checksums and keyed parity",
    );

    phase("Restore D1 and R2 bindings");
    await withWorker(storage, settings, current, async (worker) => {
      const db = await worker.getD1Database("DB");
      await db.prepare("SELECT 1").first();
      for (const binding of bucketBindings) {
        const bucket = await worker.getR2Bucket(binding);
        for (const [index, object] of manifest.objects[binding].entries()) {
          const contents = await Bun.file(
            objectFile(parity, binding, index),
          ).arrayBuffer();
          await bucket.put(object.key, contents);
        }
      }
    });
    d1 = await databaseFile(storage);
    {
      using initialized = new Database(d1);
      const mode = initialized
        .query<{ journal_mode: string }, []>("PRAGMA journal_mode = DELETE")
        .get();
      check(
        mode?.journal_mode === "delete",
        "Could not close the empty D1 journal before loading the restore.",
      );
    }
    await copyFile(parityDB, d1);
    await chmod(d1, 0o600);
    check(
      (await workspaceAudit(d1, true)).code === 0,
      "D1 backing copy failed keyed parity.",
    );
    pass("Writable D1 seeded from the restored baseline");

    const checkObjects = async (worker: Miniflare) => {
      for (const binding of bucketBindings) {
        const bucket = await worker.getR2Bucket(binding);
        const list = await bucket.list();
        check(
          !list.truncated &&
            list.objects.length === manifest.objects[binding].length,
          "R2 object count mismatch.",
        );
        for (const object of manifest.objects[binding]) {
          const stored = await bucket.get(object.key);
          check(stored, "Restored R2 object missing.");
          const actual = await fileDigest(
            new Blob([await stored.arrayBuffer()]).stream(),
          );
          check(
            actual.sha256 === object.sha256 && actual.size === object.size,
            "Restored R2 digest mismatch.",
          );
        }
      }
    };
    const attachmentKey = taskAttachmentObjectKey(
      fixture.owner,
      fixture.sharedTask,
      fixture.attachmentObject,
    );
    const attachment = manifest.objects.FILE_UPLOADS.find(
      (object) => object.key === attachmentKey,
    );
    check(attachment, "Fixture attachment missing.");
    const checkAttachment = async (
      client: Awaited<ReturnType<typeof signIn>>,
    ) => {
      const response = await status(
        await client.call(
          taskAttachmentApi(fixture.sharedTask, fixture.attachment),
        ),
        200,
        "Attachment download",
      );
      check(
        response.body &&
          (await fileDigest(response.body)).sha256 === attachment.sha256,
        "Attachment download digest mismatch.",
      );
    };

    const id = crypto.randomUUID();
    const receipt = crypto.randomUUID();
    const [firstId, secondId] = [id, fixture.file].sort();
    const relation = { kind: "related", firstId, secondId };
    const fileSearch: SavedView[] = [];
    const taskDefinition = taskViewDefinition({
      filters: emptyFilters,
      sort: "due",
    });

    phase("Current Worker startup, sign-in and restored bindings");
    const beforeSwap = await withWorker(
      storage,
      settings,
      current,
      async (worker) => {
        const db = await worker.getD1Database("DB");
        const mirrorCount = await db
          .prepare("SELECT count(*) AS count FROM task_views")
          .first("count");
        same(
          mirrorCount,
          initialSoup?.views.mirrors,
          "D1 binding did not open the restored copy.",
        );
        phase("Read back restored R2 objects");
        await checkObjects(worker);
        pass("All 9 R2 objects match after loading the bindings");
        const ownerClient = await signIn(origin, owner);
        const memberClient = await signIn(origin, member);
        await checkAttachment(ownerClient);
        pass("Current attachment download");

        phase("Current Tasks, Files and Search writes");
        const view = await ownerClient.write({
          _tag: "Create",
          id,
          name: "Rehearsal task",
          definition: taskDefinition,
        });
        const changed = await ownerClient.write({
          ...view,
          _tag: "Update",
          name: "Current edit",
        });
        same(
          changed.definition,
          taskDefinition,
          "Current Tasks definition mismatch.",
        );
        await ownerClient.expectStatus(
          409,
          "Stale current revision",
          savedViewsApi,
          "POST",
          {
            ...view,
            _tag: "Update",
            name: "Stale edit",
          },
        );
        const other = await memberClient.write({
          _tag: "Create",
          id,
          name: "Other account",
          definition: taskViewDefinition({
            filters: emptyFilters,
            sort: "priority",
          }),
        });
        for (const definition of Object.values(definitions)) {
          const saved = await ownerClient.write({
            _tag: "Create",
            id: crypto.randomUUID(),
            name: "Saved fixture",
            definition,
          });
          same(
            saved.definition,
            definition,
            "Current Files or Search definition mismatch.",
          );
          const editedDefinition =
            definition.source === "files"
              ? ({
                  ...definition,
                  query: { ...definition.query, category: "image" },
                } as const)
              : ({
                  ...definition,
                  query: { ...definition.query, query: "fixture" },
                } as const);
          const edited = await ownerClient.write({
            ...saved,
            _tag: "Update",
            name: "Edited fixture",
            definition: editedDefinition,
          });
          check(
            edited.name === "Edited fixture",
            "Current Files or Search rename missing.",
          );
          same(
            edited.definition,
            editedDefinition,
            "Current Files or Search definition edit missing.",
          );
          fileSearch.push(edited);
        }
        pass("Current Tasks, Files and Search accepted definitions and edits");

        phase("Current related results and account isolation");
        const relatedPath = itemRelationApi(id, fixture.file);
        await ownerClient.expectStatus(
          204,
          "Related write",
          relatedPath,
          "PUT",
        );
        same(
          await ownerClient.relatedIds(id),
          [fixture.file],
          "Owner Related result mismatch.",
        );
        same(
          await memberClient.relatedIds(id),
          [],
          "Member saw the owner's Related result.",
        );
        await memberClient.expectStatus(
          404,
          "Member cross-account Related write",
          relatedPath,
          "PUT",
        );
        await ownerClient.expectStatus(
          403,
          "Cross-account view write",
          savedViewsApi,
          "POST",
          {
            ...other,
            _tag: "Update",
          },
          member.account,
        );
        await ownerClient.expectStatus(
          403,
          "Cross-account cursor replay",
          `${itemChangesApi}?after=0`,
          "GET",
          undefined,
          member.account,
        );
        same(
          await ownerClient.taskViews(),
          [changed],
          "Owner task view list leaked the colliding ID.",
        );
        same(
          await memberClient.taskViews(),
          [other],
          "Member task view list leaked the colliding ID.",
        );
        const memberPage = await memberClient.page();
        check(
          hasView(memberPage, other),
          "Member feed did not contain its own view.",
        );
        const initial = await ownerClient.page();
        for (const saved of fileSearch) {
          check(
            hasView(initial, saved),
            "Feed did not contain the accepted Files or Search edit.",
          );
        }
        pass(
          "Current lists, writes, Related and feed scoped to both signed-in accounts",
        );

        phase("Current Delete and feed tombstones");
        await ownerClient.write(
          { _tag: "Delete", id, revision: changed.revision, receipt },
          revisionedTaskViewsApi,
        );
        const deleted = await ownerClient.page(initial.version);
        check(
          deleted.version > initial.version,
          "Cursor did not advance on Delete.",
        );
        check(
          deleted.changes.length === 2 &&
            deleted.changes.some((change) =>
              isDeepStrictEqual(change, { kind: "item", id, value: null }),
            ) &&
            deleted.changes.some((change) =>
              isDeepStrictEqual(change, { ...relation, linked: false }),
            ),
          "View and Related tombstones were not both observed.",
        );
        pass(
          "Current Delete advanced an existing cursor and produced both tombstones",
        );
        return { changed, other, deleted, memberPage };
      },
    );

    // Each withWorker call awaits disposal. Only one build serves this storage
    // during a phase, with the original bundle reused on the final restart.
    phase("Rollback Worker startup and sign-in");
    const rollbackEdit = await withWorker(
      storage,
      settings,
      rollback,
      async () => {
        const ownerClient = await signIn(origin, owner);
        const memberClient = await signIn(origin, member);
        await checkAttachment(ownerClient);
        pass("Rollback attachment download");
        same(
          await ownerClient.legacyViews(),
          [],
          "Rollback did not observe the hidden view.",
        );
        same(
          await memberClient.legacyViews(),
          [asTaskView(beforeSwap.other)],
          "Rollback listed a view from the other account.",
        );

        phase("Rollback stale receipt rejection, Undo and edit");
        await ownerClient.expectStatus(
          404,
          "Stale receipt",
          taskViewsApi,
          "POST",
          {
            _tag: "Restore",
            id,
            receipt: crypto.randomUUID(),
          },
        );
        await memberClient.expectStatus(
          404,
          "Other account's receipt",
          taskViewsApi,
          "POST",
          {
            _tag: "Restore",
            id,
            receipt,
          },
          owner.account,
        );
        same(
          await ownerClient.legacyViews(),
          [],
          "A rejected receipt made the view visible.",
        );
        same(
          await ownerClient.legacyWrite({ _tag: "Restore", id, receipt }),
          asTaskView(beforeSwap.changed),
          "Rollback Undo did not restore the current definition.",
        );
        same(
          await ownerClient.legacyViews(),
          [asTaskView(beforeSwap.changed)],
          "Rollback could not list the restored current edit.",
        );
        const edited = (await ownerClient.legacyWrite({
          _tag: "Rename",
          id,
          name: "Rollback edit",
        })) as { name: string };
        check(
          edited.name === "Rollback edit",
          "Rollback rename was not accepted.",
        );
        same(
          await memberClient.legacyViews(),
          [asTaskView(beforeSwap.other)],
          "Rollback changed the other account's view.",
        );
        pass(
          "Rollback rejected stale and cross-account receipts, undid Delete, read the current definition and accepted a rename",
        );

        phase("Probe unavailable rollback routes");
        for (const [label, client, path, method, body] of [
          [
            "Soup cursor (owner)",
            ownerClient,
            `${itemChangesApi}?after=${beforeSwap.deleted.version}`,
            "GET",
            undefined,
          ],
          [
            "Soup cursor (regular account)",
            memberClient,
            `${itemChangesApi}?after=${beforeSwap.memberPage.version}`,
            "GET",
            undefined,
          ],
          [
            "Related (owner)",
            ownerClient,
            itemRelationsApi(id),
            "GET",
            undefined,
          ],
          [
            "Related (regular account)",
            memberClient,
            itemRelationsApi(id),
            "GET",
            undefined,
          ],
          ...fileSearch.map(
            (saved) =>
              [
                `${saved.definition.source} saved-view write`,
                ownerClient,
                savedViewsApi,
                "POST",
                { ...saved, _tag: "Update" },
              ] as const,
          ),
        ] as const) {
          await client.expectStatus(404, label, path, method, body);
          unavailable.push({ path: label, status: 404 });
        }
        unverified.push(
          "Rollback-build Soup cursor responses, Related results, and Files and Search saved-view writes",
        );
        return edited;
      },
    );

    phase("Restart current Worker and replay pre-swap cursors");
    await withWorker(storage, settings, current, async (worker) => {
      const ownerClient = await signIn(origin, owner);
      const memberClient = await signIn(origin, member);
      const resumed = await ownerClient.page(beforeSwap.deleted.version);
      check(
        resumed.version > beforeSwap.deleted.version,
        "Current cursor did not advance after rollback Undo.",
      );
      const view = resumed.changes.find(
        (change) => change.kind === "item" && change.id === id,
      );
      check(
        view?.kind === "item" && view.value?.kind === "view" && view.value.view,
        "View did not reappear on cursor replay.",
      );
      check(
        view.value.title === rollbackEdit.name,
        "Rollback rename was not visible to the resumed current build.",
      );
      same(
        view.value.view.definition,
        taskDefinition,
        "Rollback changed the original task definition.",
      );
      check(
        resumed.changes.some((change) =>
          isDeepStrictEqual(change, { ...relation, linked: true }),
        ),
        "Related link did not reappear on cursor replay.",
      );
      const memberReplay = await memberClient.page(
        beforeSwap.memberPage.version,
      );
      check(
        memberReplay.version === beforeSwap.memberPage.version &&
          memberReplay.changes.length === 0,
        "Rollback touched the other account's feed.",
      );
      same(
        await memberClient.taskViews(),
        [beforeSwap.other],
        "Rollback changed the other account's view or revision.",
      );
      same(
        await memberClient.relatedIds(id),
        [],
        "Member saw Related records after the swap.",
      );
      same(
        await ownerClient.relatedIds(id),
        [fixture.file],
        "Owner's Related result did not return.",
      );
      pass(
        "Resumed existing cursors without a full resync, observed both reappearances and confirmed account isolation",
      );

      phase("Resumed current Files and Search definitions and R2");
      const viewFeed = await ownerClient.page();
      for (const saved of fileSearch) {
        check(
          hasView(viewFeed, saved),
          "Files or Search edit did not survive the swap.",
        );
      }
      await checkObjects(worker);
      await checkAttachment(ownerClient);
      pass("Files and Search edits survived and all 9 R2 objects still match");
    });
  } catch (error) {
    failure = `${active}: ${error instanceof RehearsalError ? error.message : "Could not complete the check."}`;
    unverified.push(`Remaining rehearsal checks after ${active}`);
  }

  try {
    if (d1 && originalSchema && initialSoup) {
      phase("Post-run Soup and workspace audits");
      const [soup, workspace] = await Promise.all([
        runSoupAudit([d1]),
        workspaceAudit(d1),
      ]);
      auditCodes = { soup: soup.code, workspace: workspace.code };
      check(
        soup.code < 2 && workspace.code < 2,
        "Soup or workspace audit did not run.",
      );
      const { views: soupViews, ...otherCounts } = JSON.parse(
        soup.output,
      ) as ReturnType<typeof auditSoup>;
      views = soupViews;
      const { views: _baselineViews, ...initialCounts } = initialSoup;
      same(
        otherCounts,
        initialCounts,
        "Unrelated Soup counts changed from the legacy fixture baseline.",
      );
      const { savedViews, issues } = JSON.parse(workspace.output);
      same(
        savedViews,
        views,
        "Soup and workspace saved-view audit counts disagree.",
      );
      check(
        workspace.code === 0 && issues.invalidSavedViews === 0,
        "Workspace audit reported saved-view gaps.",
      );
      for (const field of [
        "missingMirrors",
        "orphanMirrors",
        "mismatchedMirrors",
        "mismatchedVisibility",
        "missingItems",
        "orphanItems",
        "missingItemKeys",
        "invalidItemKeys",
      ] as const)
        check(
          views[field] === 0,
          "Soup audit reported a mirror or item integrity gap.",
        );
      same(
        mirrorSchema(d1),
        originalSchema,
        "Mirror table or trigger definitions changed.",
      );
      pass(
        "Post-run Soup and workspace audits report zero mirror integrity gaps and unchanged mirror DDL",
      );
    }
  } catch (error) {
    finalCheckFailures.push(
      `${active}: ${error instanceof RehearsalError ? error.message : "Could not complete the check."}`,
    );
  }
  try {
    if (parityDigest && baselineDigest) {
      phase("Final immutable parity baseline");
      same(
        await digest(parityDB),
        parityDigest,
        "Restored parity database changed.",
      );
      same(
        await digest(baseline),
        baselineDigest,
        "Keyed parity report changed.",
      );
      pass("Immutable restored database and keyed baseline report unchanged");
    }
  } catch (error) {
    finalCheckFailures.push(
      `${active}: ${error instanceof RehearsalError ? error.message : "Could not complete the check."}`,
    );
  }
  return {
    startedAt,
    builds,
    migration,
    bindings: bindingEvidence,
    passed,
    unavailable,
    auditCodes,
    views,
    failure,
    finalCheckFailures,
    unverified,
    retirement: "blocked",
  };
}

check(Bun.argv.length <= 3, "Pass at most one current Worker Git revision.");
const directory = await mkdtemp(join(tmpdir(), "saved-view-worker-"));
try {
  const result = await rehearse(directory, Bun.argv[2] ?? "HEAD");
  console.log(JSON.stringify(result, null, 2));
  if (result.failure || result.finalCheckFailures.length) process.exitCode = 1;
} finally {
  await rm(directory, { recursive: true, force: true });
}
