import { expect, it } from "@effect/vitest";
import { vi } from "vitest";

vi.mock("@orumai/ui", async () => {
  const { Combobox, Dialog, Popover } = await import(
    import.meta.resolve("@foldkit/ui", import.meta.resolve("@orumai/ui"))
  );
  const menu =
    await import("../../../packages/ui/src/item-action-menu-state.ts");
  return {
    Dialog,
    DropdownMenu:
      await import("../../../packages/ui/src/dropdown-menu-state.ts"),
    Sheet: Dialog,
    Popover,
    ItemActionMenu: {
      ...menu,
      create: () => ({ update: menu.createUpdate() }),
    },
    MultiCombobox: { Model: Combobox.Multi.Model, Message: Combobox.Message },
  };
});
import { type StoredFile } from "./files-contract.ts";
import * as Files from "./files.ts";

const accountId = "fixture";
const original: StoredFile = {
  id: crypto.randomUUID(),
  revision: crypto.randomUUID(),
  name: "Fixture",
  authored: true,
  size: 5,
  mediaType: "text/markdown",
  createdAt: 1,
  updatedAt: 1,
  tagIds: [],
  previewType: null,
};
const updated = { ...original, revision: crypto.randomUUID(), name: "Updated" };
const { Message } = Files;
const replica = (model: Files.Model, version: number, files: StoredFile[]) =>
  Files.update(
    model,
    Message.ReplicaChanged({ accountId, index: { version, files, tags: [] } }),
  );
const open = () =>
  replica(
    {
      ...Files.initial,
      session: { id: crypto.randomUUID(), accountId },
      selectedId: original.id,
    },
    1,
    [original],
  ).model;

it("combines category and tag filters using stored file metadata", () => {
  const tag = crypto.randomUUID();
  const upload = { ...original, authored: false, tagIds: [tag] };
  const files: StoredFile[] = [
    original,
    {
      ...upload,
      mediaType: "application/octet-stream",
      previewType: "image/png",
    },
    { ...upload, mediaType: "image/svg+xml" },
    { ...upload, mediaType: "application/pdf" },
    { ...upload, mediaType: "text/plain" },
    { ...upload, mediaType: "application/msword" },
    { ...upload, mediaType: "application/zip" },
  ];
  const images = { category: "image", tagFilter: tag } as const;
  const documents = { category: "document", tagFilter: null } as const;
  expect(files.filter((file) => Files.matchesFileFilter(file, images))).toEqual(
    files.slice(1, 3),
  );
  expect(
    files.filter((file) => Files.matchesFileFilter(file, documents)),
  ).toEqual([original, ...files.slice(3, 6)]);
  expect(
    files.filter((file) =>
      Files.matchesFileFilter(file, { ...documents, tagFilter: tag }),
    ),
  ).toEqual(files.slice(3, 6));
  expect(Files.fileType(upload)).toBe("document");
});

it("ignores late cache and HTTP results after a revision changes or a file is deleted", () => {
  const first = open();
  const request = first.request!.id;
  const newer = replica(first, 2, [updated]).model;
  expect(newer.request?.id).not.toBe(request);
  expect(
    Files.update(newer, Message.LookedUpDocument({ request, markdown: "Old" }))
      .model,
  ).toBe(newer);
  expect(
    Files.update(
      newer,
      Message.DocumentLoaded({
        request,
        document: { file: original, markdown: "Old" },
      }),
    ).model,
  ).toBe(newer);

  const deleted = replica(newer, 3, []).model;
  const late = Files.update(
    deleted,
    Message.DocumentLoaded({
      request: newer.request!.id,
      document: { file: updated, markdown: "Also old" },
    }),
  );
  expect(late.model.index?.files).toEqual([]);
  expect(late.model.documents).toEqual({});
});

it("starts a fresh lookup for a new revision after an unavailable body", () => {
  const first = open();
  const failed = Files.update(
    first,
    Message.Failed({ request: first.request!.id, error: "Unavailable" }),
  ).model;
  expect(Files.documentLoadFailed(failed, original)).toBe(true);
  const newer = replica(failed, 2, [updated]).model;
  expect(newer.documentLoadFailed).toBeNull();
  const cached = Files.update(
    newer,
    Message.LookedUpDocument({ request: newer.request!.id, markdown: "" }),
  );
  expect(cached.model.documents[original.id]?.saved).toEqual({
    file: updated,
    markdown: "",
  });
  expect(cached.commands).toBeUndefined();
});

it("keeps an editable draft when a different revision arrives and applies the existing conflict workflow", () => {
  const first = open();
  const loaded = Files.update(
    first,
    Message.LookedUpDocument({
      request: first.request!.id,
      markdown: "Original",
    }),
  ).model;
  const edited = Files.update(
    loaded,
    Message.EditedDocument({
      id: original.id,
      field: "markdown",
      value: "My draft",
    }),
  ).model;
  const newer = replica(edited, 2, [updated]).model;
  expect(newer.documents[original.id]?.markdown).toBe("My draft");
  expect(newer.request).toBeNull();
  const saving = Files.update(
    newer,
    Message.BlurredDocument({ id: original.id }),
  ).model;
  expect(saving.request?.operation).toMatchObject({
    _tag: "SaveDocument",
    input: { revision: original.revision, markdown: "My draft" },
  });
  const document = { file: updated, markdown: "Other change" };
  const conflict = Files.update(
    saving,
    Message.DocumentSaved({
      request: saving.request!.id,
      conflict: true,
      document,
    }),
  ).model;
  expect(conflict.documents[original.id]).toMatchObject({
    markdown: "My draft",
    latest: document,
  });
});
