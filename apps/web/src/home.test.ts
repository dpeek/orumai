import { expect, it } from "@effect/vitest";
import { vi } from "vitest";
import type { StoredFile } from "./files-contract.ts";
import {
  homeDocumentWindowMs,
  projectRecentDocuments,
} from "./home-contract.ts";
import { initial, Message, selectionIncluded, update } from "./home.ts";

vi.mock("@orumai/ui", () => ({
  mailIconPaths: [],
  taskIconPaths: [],
}));

const now = Date.UTC(2026, 11, 4);
const file = (
  number: number,
  updatedAt: number,
  name = `Document ${number}`,
): StoredFile => {
  const id = `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
  return {
    id,
    revision: id,
    updatedAt,
    createdAt: 0,
    name,
    authored: true,
    size: 10,
    mediaType: "text/markdown",
    tagIds: [],
    previewType: null,
  };
};

it("projects only authored documents in the inclusive window, newest first with descending IDs for ties", () => {
  const since = now - homeDocumentWindowMs;
  const oldest = file(1, since);
  const newest = file(2, now);
  const older = file(3, since - 1);
  const future = file(4, now + 1);
  const upload = { ...file(5, now), authored: false };
  const files = [oldest, older, newest, future, upload];
  expect(projectRecentDocuments(files, now)).toEqual([
    { id: newest.id, title: newest.name, updatedAt: now },
    { id: oldest.id, title: oldest.name, updatedAt: since },
  ]);

  const ties = [8, 6, 7, 9, 10].map((number) => file(number, since + 1));
  expect(
    projectRecentDocuments([...files, ...ties], now).map(({ id }) => id),
  ).toEqual([newest.id, ...[10, 9, 8, 7].map((number) => file(number, 0).id)]);
});

it("keeps newer local documents when a cold request completes and refreshes only tasks and mail", () => {
  const currentTime = Date.now();
  const original = file(1, currentTime);
  const old = file(2, currentTime - homeDocumentWindowMs - 1000);
  const selection = { source: "documents", id: original.id } as const;
  const index = (version: number, files: StoredFile[]) =>
    Message.FilesIndexChanged({ index: { version, files, tags: [] } });

  expect(update(initial, Message.RefreshRequested()).commands).toBeUndefined();
  const miss = update(initial, Message.FilesCacheMissed()).model;
  const cold = update(miss, Message.RefreshRequested());
  expect(cold.commands?.[0]?.args).toMatchObject({ source: null });
  const request = cold.model.request!;
  const cached = update(cold.model, index(1, [original, old]));
  expect(cached.commands).toBeUndefined();
  expect(selectionIncluded(selection, cached.model.feed)).toBe(true);
  const renamed = { ...original, name: "Renamed" };
  const eligible = { ...old, updatedAt: currentTime };
  const live = update(cached.model, index(2, [renamed, eligible]));
  expect(live.commands).toBeUndefined();
  expect(live.model.feed.documents?.map(({ title }) => title)).toEqual([
    eligible.name,
    renamed.name,
  ]);
  expect(update(live.model, index(1, [original])).model).toBe(live.model);

  const loaded = update(
    live.model,
    Message.Loaded({ request, feed: { tasks: [], documents: [], mail: null } }),
  ).model;
  expect(loaded.feed).toEqual({
    tasks: [],
    documents: live.model.feed.documents,
    mail: null,
  });
  const deleted = update(loaded, index(3, []));
  expect(deleted.commands).toBeUndefined();
  expect(deleted.model.feed.documents).toEqual([]);
  expect(selectionIncluded(selection, deleted.model.feed)).toBe(false);
  expect(
    update(deleted.model, Message.RefreshRequested()).commands?.[0]?.args,
  ).toMatchObject({ source: "tasks-and-mail" });
  expect(
    update(deleted.model, Message.Retried({ source: "mail" })).commands?.[0]
      ?.args,
  ).toMatchObject({ source: "mail" });
  expect(
    update(deleted.model, Message.Retried({ source: "documents" })).commands,
  ).toBeUndefined();
  expect(
    update(initial, Message.Loaded({ request, feed: loaded.feed })).model,
  ).toBe(initial);
});

it("ignores a pending response after mail access changes and keeps a confirmed empty index", () => {
  const empty = update(
    initial,
    Message.FilesIndexChanged({ index: { version: 0, files: [], tags: [] } }),
  ).model;
  const pending = update(empty, Message.RefreshRequested());
  const access = update(
    pending.model,
    Message.MailAccessChanged({ refresh: true }),
  );
  expect(access.commands?.[0]?.args).toMatchObject({
    source: "tasks-and-mail",
  });
  expect(
    update(
      access.model,
      Message.Loaded({
        request: pending.model.request!,
        feed: { mail: null, documents: null },
      }),
    ).model,
  ).toBe(access.model);
  expect(
    update(
      access.model,
      Message.Loaded({
        request: access.model.request!,
        feed: { tasks: null, mail: [] },
      }),
    ).model.feed,
  ).toEqual({ tasks: null, documents: [], mail: [] });
});
