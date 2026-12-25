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
  Unavailable,
  rollbackRevision as legacyRevision,
  withWorker,
} from "./saved-view-worker-runtime.ts";

const missingArtifact = (): never => {
  throw new Unavailable(
    "Could not resolve or build the pinned Worker artifact.",
  );
};
const missingBinding = (): never => {
  throw new Unavailable("Could not open the isolated Worker binding.");
};
const artifact = (resolve: () => string) => {
  try {
    return resolve();
  } catch {
    return missingArtifact();
  }
};

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new RehearsalError(message);
}
function same(actual: unknown, expected: unknown, message: string) {
  check(isDeepStrictEqual(actual, expected), message);
}
async function status(response: Response, expected: number, label: string) {
  if (response.status !== expected) {
    await response.body?.cancel();
    const ErrorType = response.status === 404 ? Unavailable : RehearsalError;
    throw new ErrorType(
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
    }).catch(() => {
      throw new Unavailable("Loopback request could not reach the Worker.");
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

const sourceGate = (view: SavedView) =>
  view.definition.source === "files"
    ? "Files definition and edit"
    : "Search definition and edit";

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

type Client = Awaited<ReturnType<typeof signIn>>;
type Build = "current" | "candidate" | "legacy";
type Result = "pass" | "fail" | "unverified";

const gatePlan = {
  setup: [
    "Prerequisites",
    "Current artifact",
    "Rollback artifact",
    "Archive parity",
    "Restored local bindings",
  ],
  current: [
    "Startup and sign-in",
    "R2 checksums and attachment",
    "Tasks writes",
    "Files definition and edit",
    "Search definition and edit",
    "Account isolation and cursor capture",
    "Delete and tombstones",
  ],
  candidate: [
    "Startup and sign-in",
    "R2 checksums and attachment",
    "Account isolation and cursor replay",
    "Tasks stale revision and receipt, Undo and edit",
    "Files definition and edit",
    "Search definition and edit",
    "Cursor advancement and account isolation after edits",
  ],
  legacy: [
    "Startup and sign-in",
    "R2 checksums and attachment",
    "Tasks receipt checks, Undo and edit",
    "Files write",
    "Search write",
    "Soup cursors",
    "Related results",
  ],
  resumed: [
    "Startup and sign-in",
    "Tasks edit and cursor continuity",
    "Account isolation and Related results",
    "Files definition and edit",
    "Search definition and edit",
    "R2 checksums and attachment",
  ],
  final: ["Soup and workspace audits", "Immutable parity database and report"],
} as const;
type Phase = keyof typeof gatePlan;
type Gate = {
  build: Build | null;
  phase: Phase;
  name: string;
  result: Result;
  detail?: string;
};

async function rehearse(
  directory: string,
  currentRef: string,
  candidateRef?: string,
) {
  const startedAt = new Date().toISOString();
  const rollbackBuild = candidateRef === undefined ? "legacy" : "candidate";
  const phases: Partial<Record<Phase, Build | null>> = {
    setup: null,
    current: "current",
    [rollbackBuild]: rollbackBuild,
    resumed: "current",
    final: null,
  };
  const gates: Gate[] = Object.entries(phases).flatMap(([phase, build]) =>
    gatePlan[phase as Phase].map((name) => ({
      build:
        name === "Current artifact"
          ? "current"
          : name === "Rollback artifact"
            ? rollbackBuild
            : build,
      phase: phase as Phase,
      name,
      result: "unverified" as const,
    })),
  );
  let active = gates[0]!;
  const phase = <P extends Phase>(
    stage: P,
    name: (typeof gatePlan)[P][number],
  ) => {
    active = gates.find((gate) => gate.phase === stage && gate.name === name)!;
  };
  const pass = () => {
    active.result = "pass";
  };
  const record = (error: unknown) => {
    active.result = error instanceof Unavailable ? "unverified" : "fail";
    active.detail =
      error instanceof RehearsalError
        ? error.message
        : "Could not complete the check.";
  };
  const builds: Partial<Record<Build, { revision: string; bundle?: string }>> =
    {};
  const source = join(directory, "fixture");
  const parity = join(directory, "restored");
  const parityDB = join(parity, "database.sqlite");
  const storage = join(directory, "bindings");
  const baseline = join(directory, "baseline.json");
  const key = join(source, "audit.key");
  let migration: string | undefined;
  let d1: string | undefined;
  let parityDigest: Awaited<ReturnType<typeof digest>> | undefined;
  let baselineDigest: Awaited<ReturnType<typeof digest>> | undefined;
  let originalSchema: ReturnType<typeof mirrorSchema> | undefined;
  let initialSoup: ReturnType<typeof auditSoup> | undefined;
  let views: ReturnType<typeof auditSoup>["views"] | undefined;
  let auditCodes: { soup: number; workspace: number } | undefined;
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
      if (!Bun.which(tool))
        throw new Unavailable(`Missing archive tool ${tool}.`);
    pass();
    phase("setup", "Current artifact");
    const currentRevision = artifact(() => commit(currentRef));
    builds.current = { revision: currentRevision };
    const currentSource = join(directory, "current");
    const current = await buildWorker(currentSource, currentRevision).catch(
      missingArtifact,
    );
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
    // The pre-Soup Worker needs the historical mirror schema.
    const retirement = migrations.findIndex((file) =>
      file.endsWith("_retire_task_view_mirror/migration.sql"),
    );
    const latestMigration = migrations.at(retirement < 0 ? -1 : retirement - 1);
    check(latestMigration, "Current Worker source contains no migrations.");
    migration = dirname(latestMigration);

    pass();

    phase("setup", "Rollback artifact");
    const rollbackRevision = artifact(() =>
      commit(candidateRef ?? legacyRevision),
    );
    builds[rollbackBuild] = { revision: rollbackRevision };
    if (candidateRef) {
      check(
        rollbackRevision !== currentRevision,
        "Use two distinct Worker revisions.",
      );
      command([
        "git",
        "merge-base",
        "--is-ancestor",
        rollbackRevision,
        currentRevision,
      ]);
    } else {
      const legacyStore = command([
        "git",
        "show",
        `${rollbackRevision}:apps/web/src/server/task-views-store.ts`,
      ]);
      check(
        legacyStore.includes("FROM task_views") &&
          legacyStore.includes("UPDATE task_views"),
        "Legacy source must read and write the mirror.",
      );
    }
    const rollback = await buildWorker(
      join(directory, rollbackBuild),
      rollbackRevision,
    ).catch(missingArtifact);
    builds[rollbackBuild].bundle = rollback.hash;
    check(rollback.hash !== current.hash, "Worker bundles are identical.");
    pass();

    phase("setup", "Archive parity");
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
      await upgradeSoupWorkspaceFixture(sqlite, {
        beforeMirrorRetirement: true,
      });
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
    pass();

    phase("setup", "Restored local bindings");
    await withWorker(storage, settings, current, async (worker) => {
      const db = await worker.getD1Database("DB").catch(missingBinding);
      await db.prepare("SELECT 1").first();
      for (const binding of bucketBindings) {
        const bucket = await worker.getR2Bucket(binding).catch(missingBinding);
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
    pass();

    const checkObjects = async (worker: Miniflare) => {
      for (const binding of bucketBindings) {
        const bucket = await worker.getR2Bucket(binding).catch(missingBinding);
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
    const staleReceipt = crypto.randomUUID();
    const receipt = crypto.randomUUID();
    const [firstId, secondId] = [id, fixture.file].sort();
    const relation = { kind: "related", firstId, secondId };
    const fileSearch: SavedView[] = [];
    const taskDefinition = taskViewDefinition({
      filters: emptyFilters,
      sort: "due",
    });

    const checkDeleted = (page: ItemPage, cursor: number) => {
      check(page.version > cursor, "Cursor did not advance on Delete.");
      check(
        page.changes.length === 2 &&
          page.changes.some((change) =>
            isDeepStrictEqual(change, { kind: "item", id, value: null }),
          ) &&
          page.changes.some((change) =>
            isDeepStrictEqual(change, { ...relation, linked: false }),
          ),
        "View and Related tombstones were not both observed.",
      );
    };
    const checkReappeared = (
      page: ItemPage,
      cursor: number,
      view: SavedView,
    ) => {
      check(
        page.version > cursor && hasView(page, view),
        "View did not reappear on cursor replay.",
      );
      check(
        page.changes.some((change) =>
          isDeepStrictEqual(change, { ...relation, linked: true }),
        ),
        "Related link did not reappear on cursor replay.",
      );
    };
    const checkMember = async (
      client: Client,
      view: SavedView,
      cursor: number,
    ) => {
      same(
        await client.taskViews(),
        [view],
        "Other account's view or revision changed.",
      );
      const page = await client.page(cursor);
      check(
        page.version === cursor && page.changes.length === 0,
        "Other account's feed changed.",
      );
      same(
        await client.relatedIds(id),
        [],
        "Other account saw the owner's Related result.",
      );
    };
    const checkIsolation = async (
      ownerClient: Client,
      memberClient: Client,
      other: SavedView,
      cursor: number,
      view?: SavedView,
    ) => {
      await checkMember(memberClient, other, cursor);
      same(
        await ownerClient.taskViews(),
        view ? [view] : [],
        "Owner Tasks list differed or leaked the colliding view.",
      );
      if (view) {
        same(
          await ownerClient.relatedIds(id),
          [fixture.file],
          "Owner's Related result did not return.",
        );
      } else {
        await ownerClient.expectStatus(
          404,
          "Hidden view Related result",
          itemRelationsApi(id),
        );
      }
      await memberClient.expectStatus(
        404,
        "Cross-account Related write",
        itemRelationApi(id, fixture.file),
        "PUT",
      );
      await ownerClient.expectStatus(
        403,
        "Cross-account view write",
        savedViewsApi,
        "POST",
        { ...other, _tag: "Update" },
        member.account,
      );
      await memberClient.expectStatus(
        403,
        "Cross-account cursor replay",
        `${itemChangesApi}?after=${cursor}`,
        "GET",
        undefined,
        owner.account,
      );
    };

    const checkRejectedUndo = async (
      ownerClient: Client,
      memberClient: Client,
    ) => {
      const restore = { _tag: "Restore", id, receipt };
      await ownerClient.expectStatus(
        404,
        "Stale receipt",
        revisionedTaskViewsApi,
        "POST",
        { ...restore, receipt: staleReceipt },
      );
      // A colliding visible view in the member's account still rejects the owner's receipt.
      await memberClient.expectStatus(
        409,
        "Other account receipt",
        revisionedTaskViewsApi,
        "POST",
        restore,
      );
      await memberClient.expectStatus(
        403,
        "Cross-account Undo",
        revisionedTaskViewsApi,
        "POST",
        restore,
        owner.account,
      );
      same(
        await ownerClient.taskViews(),
        [],
        "A rejected receipt made the view visible.",
      );
    };

    phase("current", "Startup and sign-in");
    const beforeSwap = await withWorker(
      storage,
      settings,
      current,
      async (worker) => {
        const db = await worker.getD1Database("DB").catch(missingBinding);
        const mirrorCount = await db
          .prepare("SELECT count(*) AS count FROM task_views")
          .first("count");
        same(
          mirrorCount,
          initialSoup?.views.mirrors,
          "D1 binding did not open the restored copy.",
        );
        const ownerClient = await signIn(origin, owner);
        const memberClient = await signIn(origin, member);
        pass();
        phase("current", "R2 checksums and attachment");
        await checkObjects(worker);
        await checkAttachment(ownerClient);
        pass();

        phase("current", "Tasks writes");
        const originalCursor = (await ownerClient.page()).version;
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
        const ownerCursor = (await ownerClient.page(originalCursor)).version;
        const other = await memberClient.write({
          _tag: "Create",
          id,
          name: "Other account",
          definition: taskViewDefinition({
            filters: emptyFilters,
            sort: "priority",
          }),
        });
        const afterMemberWrite = await ownerClient.page(ownerCursor);
        check(
          afterMemberWrite.version === ownerCursor &&
            afterMemberWrite.changes.length === 0,
          "Member write advanced the owner's feed.",
        );
        same(
          await ownerClient.taskViews(),
          [changed],
          "Member write changed the owner's view or revision.",
        );
        pass();
        for (const definition of Object.values(definitions)) {
          phase(
            "current",
            definition.source === "files"
              ? "Files definition and edit"
              : "Search definition and edit",
          );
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
          pass();
        }

        phase("current", "Account isolation and cursor capture");
        const relatedPath = itemRelationApi(id, fixture.file);
        await ownerClient.expectStatus(
          204,
          "Related write",
          relatedPath,
          "PUT",
        );
        const memberPage = await memberClient.page();
        check(
          hasView(memberPage, other) && !hasView(memberPage, changed),
          "Member feed did not scope the colliding view.",
        );
        await checkIsolation(
          ownerClient,
          memberClient,
          other,
          memberPage.version,
          changed,
        );
        const initial = await ownerClient.page(originalCursor);
        for (const saved of fileSearch) {
          check(
            hasView(initial, saved),
            "Feed did not contain the accepted Files or Search edit.",
          );
        }
        pass();

        phase("current", "Delete and tombstones");
        await ownerClient.write(
          {
            _tag: "Delete",
            id,
            revision: changed.revision,
            receipt: staleReceipt,
          },
          revisionedTaskViewsApi,
        );
        const restored = await ownerClient.write(
          { _tag: "Restore", id, receipt: staleReceipt },
          revisionedTaskViewsApi,
        );
        same(
          asTaskView(restored),
          asTaskView(changed),
          "Current Undo lost the accepted Tasks view.",
        );
        const beforeDelete = await ownerClient.page(initial.version);
        checkReappeared(beforeDelete, initial.version, restored);
        await ownerClient.write(
          { _tag: "Delete", id, revision: restored.revision, receipt },
          revisionedTaskViewsApi,
        );
        await checkRejectedUndo(ownerClient, memberClient);
        await checkMember(memberClient, other, memberPage.version);
        const deleted = await ownerClient.page(beforeDelete.version);
        checkDeleted(deleted, beforeDelete.version);
        pass();
        return {
          view,
          changed: restored,
          other,
          deleted,
          memberPage,
          beforeDelete,
          originalCursor,
        };
      },
    );

    // Each withWorker call awaits disposal. Only one build serves this storage
    // during a phase, with the original bundle reused on the final restart.
    phase(rollbackBuild, "Startup and sign-in");
    const rolledBack = await withWorker(
      storage,
      settings,
      rollback,
      async (worker) => {
        const ownerClient = await signIn(origin, owner);
        const memberClient = await signIn(origin, member);
        pass();
        phase(rollbackBuild, "R2 checksums and attachment");
        await checkObjects(worker);
        await checkAttachment(ownerClient);
        pass();

        if (rollbackBuild === "legacy") {
          phase("legacy", "Tasks receipt checks, Undo and edit");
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

          await ownerClient.expectStatus(
            404,
            "Stale receipt",
            taskViewsApi,
            "POST",
            {
              _tag: "Restore",
              id,
              receipt: staleReceipt,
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
          pass();
          const probe = async (
            name: (typeof gatePlan.legacy)[number],
            client: Client,
            path: string,
            body?: object,
          ) => {
            phase("legacy", name);
            await client.expectStatus(
              404,
              name,
              path,
              body ? "POST" : "GET",
              body,
            );
            active.detail = "Endpoint unavailable (HTTP 404).";
          };
          for (const [client, cursor] of [
            [ownerClient, beforeSwap.deleted.version],
            [memberClient, beforeSwap.memberPage.version],
          ] as const) {
            await probe(
              "Soup cursors",
              client,
              `${itemChangesApi}?after=${cursor}`,
            );
            await probe("Related results", client, itemRelationsApi(id));
          }
          for (const saved of fileSearch)
            await probe(
              sourceGate(saved) === "Files definition and edit"
                ? "Files write"
                : "Search write",
              ownerClient,
              savedViewsApi,
              { ...saved, _tag: "Update" },
            );
          return {
            name: edited.name,
            task: undefined,
            fileSearch,
            cursor: undefined,
          };
        }

        phase("candidate", "Account isolation and cursor replay");
        await checkIsolation(
          ownerClient,
          memberClient,
          beforeSwap.other,
          beforeSwap.memberPage.version,
        );
        const replay = await ownerClient.page(beforeSwap.beforeDelete.version);
        same(
          replay,
          beforeSwap.deleted,
          "Candidate did not replay the current Delete.",
        );
        checkDeleted(replay, beforeSwap.beforeDelete.version);
        const accepted = await ownerClient.page(beforeSwap.originalCursor);
        pass();

        phase("candidate", "Tasks stale revision and receipt, Undo and edit");
        await checkRejectedUndo(ownerClient, memberClient);
        const restored = await ownerClient.write(
          { _tag: "Restore", id, receipt },
          revisionedTaskViewsApi,
        );
        same(
          asTaskView(restored),
          asTaskView(beforeSwap.changed),
          "Candidate Undo did not return the accepted Tasks view.",
        );
        same(
          restored.definition,
          beforeSwap.changed.definition,
          "Candidate lost the current Tasks definition.",
        );
        same(
          await ownerClient.taskViews(),
          [restored],
          "Candidate list did not show the accepted Tasks definition.",
        );
        await ownerClient.expectStatus(
          409,
          "Stale Tasks revision",
          savedViewsApi,
          "POST",
          {
            ...beforeSwap.view,
            _tag: "Update",
            name: "Stale edit",
          },
        );
        const undone = await ownerClient.page(replay.version);
        checkReappeared(undone, replay.version, restored);
        const task = await ownerClient.write({
          ...restored,
          _tag: "Update",
          name: "Candidate edit",
          definition: taskViewDefinition({
            filters: emptyFilters,
            sort: "updated",
          }),
        });
        check(
          task.name === "Candidate edit" &&
            task.definition.sort === "updated" &&
            task.revision !== restored.revision,
          "Candidate Tasks edit was not accepted.",
        );
        const edited = await ownerClient.page(undone.version);
        check(
          edited.version > undone.version && hasView(edited, task),
          "Candidate Tasks edit did not advance the cursor.",
        );
        pass();

        let cursor = edited.version;
        const updated: SavedView[] = [];
        for (const saved of fileSearch) {
          phase("candidate", sourceGate(saved));
          check(
            hasView(accepted, saved),
            "Candidate did not read the current definition and edit.",
          );
          const definition = saved.definition;
          check(
            definition.source !== "tasks",
            "Expected a Files or Search definition.",
          );
          const next =
            definition.source === "files"
              ? {
                  ...definition,
                  query: { ...definition.query, category: "document" as const },
                  grouped: false,
                }
              : {
                  ...definition,
                  query: { ...definition.query, query: "rollback" },
                  grouped: true,
                };
          const changed = await ownerClient.write({
            ...saved,
            _tag: "Update",
            name: "Candidate edit",
            definition: next,
          });
          same(
            changed.definition,
            next,
            "Candidate definition edit was not accepted.",
          );
          check(
            changed.name === "Candidate edit" &&
              changed.revision !== saved.revision,
            "Candidate name or revision did not change.",
          );
          const page = await ownerClient.page(cursor);
          check(
            page.version > cursor && hasView(page, changed),
            "Candidate definition edit did not advance the cursor.",
          );
          cursor = page.version;
          updated.push(changed);
          pass();
        }

        phase(
          "candidate",
          "Cursor advancement and account isolation after edits",
        );
        checkReappeared(
          await ownerClient.page(beforeSwap.deleted.version),
          beforeSwap.deleted.version,
          task,
        );
        await checkIsolation(
          ownerClient,
          memberClient,
          beforeSwap.other,
          beforeSwap.memberPage.version,
          task,
        );
        pass();
        return { name: task.name, task, fileSearch: updated, cursor };
      },
    );

    phase("resumed", "Startup and sign-in");
    await withWorker(storage, settings, current, async (worker) => {
      const ownerClient = await signIn(origin, owner);
      const memberClient = await signIn(origin, member);
      pass();

      phase("resumed", "Tasks edit and cursor continuity");
      const tasks = await ownerClient.taskViews();
      const [task] = tasks;
      check(
        tasks.length === 1 && task?.id === id && task.name === rolledBack.name,
        "Resumed current Tasks list did not return the rollback edit.",
      );
      if (rolledBack.task)
        same(
          task,
          rolledBack.task,
          "Resumed current Tasks definition or revision differed from the candidate edit.",
        );
      else
        same(
          task.definition,
          taskDefinition,
          "Legacy rollback changed the Tasks definition.",
        );
      const resumed = await ownerClient.page(beforeSwap.deleted.version);
      checkReappeared(resumed, beforeSwap.deleted.version, task);
      if (rolledBack.cursor !== undefined) {
        same(
          resumed.version,
          rolledBack.cursor,
          "Resumed current cursor diverged from the candidate.",
        );
        const continued = await ownerClient.page(rolledBack.cursor);
        same(
          continued.changes,
          [],
          "Resumed current repeated changes after the candidate cursor.",
        );
        same(
          continued.version,
          rolledBack.cursor,
          "Resumed current advanced the cursor without a write.",
        );
      }
      pass();

      for (const saved of rolledBack.fileSearch) {
        phase("resumed", sourceGate(saved));
        check(
          hasView(await ownerClient.page(beforeSwap.originalCursor), saved),
          "Resumed current did not return the accepted definition and edit.",
        );
        pass();
      }

      phase("resumed", "Account isolation and Related results");
      await checkIsolation(
        ownerClient,
        memberClient,
        beforeSwap.other,
        beforeSwap.memberPage.version,
        task,
      );
      if (rolledBack.cursor !== undefined) {
        const continued = await ownerClient.write({
          ...task,
          _tag: "Update",
          name: "Resumed edit",
        });
        const page = await ownerClient.page(rolledBack.cursor);
        check(
          page.version > rolledBack.cursor && hasView(page, continued),
          "Resumed current write did not advance the candidate cursor.",
        );
        await checkMember(
          memberClient,
          beforeSwap.other,
          beforeSwap.memberPage.version,
        );
      }
      pass();

      phase("resumed", "R2 checksums and attachment");
      await checkObjects(worker);
      await checkAttachment(ownerClient);
      pass();
    });
  } catch (error) {
    record(error);
  }

  try {
    if (d1 && originalSchema && initialSoup) {
      phase("final", "Soup and workspace audits");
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
        "legacyIds",
        "invalidMetadata",
      ] as const)
        check(
          views[field] === 0,
          "Soup audit reported a saved-view integrity gap.",
        );
      same(
        mirrorSchema(d1),
        originalSchema,
        "Mirror table or trigger definitions changed.",
      );
      pass();
    }
  } catch (error) {
    record(error);
  }
  try {
    if (parityDigest && baselineDigest) {
      phase("final", "Immutable parity database and report");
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
      pass();
    }
  } catch (error) {
    record(error);
  }
  return {
    startedAt,
    builds,
    migration,
    bindings: bindingEvidence,
    gates,
    aggregate: {
      pass: gates.filter((gate) => gate.result === "pass").length,
      fail: gates.filter((gate) => gate.result === "fail").length,
      unverified: gates.filter((gate) => gate.result === "unverified").length,
    },
    qualification: candidateRef
      ? gates.every((gate) => gate.result === "pass")
        ? "qualified"
        : "unqualified"
      : "legacy Tasks baseline",
    openGates: [
      { name: "Production D1 and R2 restore", result: "unverified" },
      { name: "Decisions History entry for this run", result: "unverified" },
    ],
    auditCodes,
    views,
    retirement: "historical fixture",
  };
}

const [, , currentRef = "HEAD", candidateRef, ...extra] = Bun.argv;
check(
  !extra.length &&
    (candidateRef === undefined ||
      [currentRef, candidateRef].every((ref) => /^[a-f0-9]{40}$/.test(ref))),
  "Usage: rehearse-saved-view-rollback.ts [current-ref] or <current-sha> <candidate-sha>.",
);

const directory = await mkdtemp(join(tmpdir(), "saved-view-worker-"));
try {
  const result = await rehearse(directory, currentRef, candidateRef);
  console.log(JSON.stringify(result, null, 2));
  if (
    result.gates.some(
      (gate) =>
        gate.result !== "pass" &&
        (candidateRef !== undefined ||
          gate.phase !== "legacy" ||
          gate.detail !== "Endpoint unavailable (HTTP 404)."),
    )
  )
    process.exitCode = 1;
} finally {
  await rm(directory, { recursive: true, force: true });
}
