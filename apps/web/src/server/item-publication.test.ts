import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import {
  seedSoupWorkspaceFixture,
  soupFixture,
  upgradeSoupWorkspaceFixture,
} from "../../../../scripts/fixtures/soup-workspaces.ts";
import { itemCatalog, itemKinds } from "../items-contract.ts";
import { ItemPage } from "../item-sync-contract.ts";
import { taskViewDefinition } from "../saved-views-contract.ts";
import { emptyFilters } from "../tasks-filters.ts";
import { testD1Database } from "./d1-test-adapter.ts";
import { probeItemScope, readProbeItemPage } from "./item-sync.ts";
import { accountSoup, workspaceSoup } from "./soup-scope.ts";

it.each(["initial", "independent"])(
  "publishes each catalog kind and its relationships in the %s workspace",
  async (workspace) => {
    using sqlite = new Database(":memory:");
    await seedSoupWorkspaceFixture(sqlite);
    await upgradeSoupWorkspaceFixture(sqlite);
    const db = testD1Database(sqlite);
    const account = soupFixture.teammate;
    const initial = workspace === "initial";
    const scope = (await probeItemScope(
      db,
      account,
      initial ? undefined : soupFixture.emptyTeam,
    ))!;
    const { prefix, column } = initial ? accountSoup : workspaceSoup;
    const owner = initial ? account : scope.workspaceId;
    const linkOwner = initial ? "owner_id" : column;
    const read = (after: number) =>
      readProbeItemPage(db, account, scope, after);
    const key = sqlite.query<{ version: number }, string[]>(
      `SELECT version FROM workspace_item_changes
       WHERE workspace_id = ? AND resource = ? AND id = ? AND second_id = ?`,
    );
    const version = (id: string, other = "") =>
      key.get(scope.workspaceId, other ? "related" : "item", id, other)
        ?.version ?? 0;
    const definition = JSON.stringify(
      taskViewDefinition({ filters: emptyFilters, sort: "due" }),
    );

    // Exercise the publication triggers directly. Initial views publish when
    // their definition arrives. Independent views only have a raw item key.
    const insert = (kind: string, id: string) => {
      // A link without its source row is deliberately hidden from sync.
      if (kind === "link")
        return sqlite.run(
          `INSERT INTO ${prefix}links (${linkOwner}, id, url, saved_at) VALUES (?, ?, ?, 1)`,
          [owner, id, `https://example.test/${id}`],
        );
      sqlite.run(
        `INSERT INTO ${prefix}items VALUES (?, ?, ?, 'Original', ?, 1, 1)`,
        [owner, id, kind, crypto.randomUUID()],
      );
      if (initial && kind === "view")
        sqlite.run(
          "INSERT INTO saved_views (account_id, item_id, definition) VALUES (?, ?, ?)",
          [owner, id, definition],
        );
    };

    // The directory lifecycle test exercises Contacts through its private source.
    for (const kind of itemKinds.filter((kind) => kind !== "contact")) {
      const a = crypto.randomUUID();
      const b = crypto.randomUUID();
      const [firstId, secondId] = a < b ? [a, b] : [b, a];
      insert(kind, firstId);
      insert(kind, secondId);
      const created = version(secondId);
      expect(version(firstId), kind).toBeGreaterThan(0);
      expect(created, kind).toBeGreaterThan(version(firstId));
      const target =
        kind === "link"
          ? { table: `${prefix}links`, column: linkOwner, field: "url" }
          : { table: `${prefix}items`, column, field: "title" };
      const where = `WHERE ${target.column} = ? AND id = ?`;
      const title =
        kind === "link" ? "https://example.test/changed" : "Renamed";
      sqlite.run(`UPDATE ${target.table} SET ${target.field} = ? ${where}`, [
        title,
        owner,
        firstId,
      ]);
      const renamed = version(firstId);
      expect(renamed, kind).toBeGreaterThan(created);
      if (itemCatalog[kind].publication === "revision") {
        sqlite.run(`UPDATE ${prefix}items SET revision = ? ${where}`, [
          crypto.randomUUID(),
          owner,
          firstId,
        ]);
        expect(version(firstId), kind).toBeGreaterThan(renamed);
      }

      // A same-kind pair exercises both endpoint checks in the account bridge.
      sqlite.run(`INSERT INTO ${prefix}item_relations VALUES (?, ?, ?)`, [
        owner,
        firstId,
        secondId,
      ]);
      const linked = version(firstId, secondId);
      expect(linked, kind).toBeGreaterThan(renamed);
      if (initial || kind !== "view") {
        const page = await read(created);
        expect(Schema.is(ItemPage)(page), kind).toBe(true);
        expect(page, kind).toMatchObject({
          changes: [
            { kind: "item", id: firstId, value: { kind, title } },
            { kind: "related", firstId, secondId, linked: true },
          ],
        });
      }
      sqlite.run(`DELETE FROM ${target.table} ${where}`, [owner, firstId]);
      expect(await read(linked), kind).toMatchObject({
        changes: expect.arrayContaining([
          { kind: "item", id: firstId, value: null },
          { kind: "related", firstId, secondId, linked: false },
        ]),
      });
    }

    for (const kind of ["mail-conversation", "unregistered"]) {
      const id = crypto.randomUUID();
      insert(kind, id);
      expect(version(id), kind).toBe(0);
      sqlite.run(`DELETE FROM ${prefix}items WHERE ${column} = ? AND id = ?`, [
        owner,
        id,
      ]);
      expect(version(id), kind).toBe(0);
    }
  },
);
