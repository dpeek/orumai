import { expect, it } from "@effect/vitest";
import { vi } from "vitest";
vi.mock("@orumai/ui", async () => {
  const state =
    await import("../../../packages/ui/src/item-action-menu-state.ts");
  const { trashIconPaths } = await import("../../../packages/ui/src/icons.ts");
  return {
    trashIconPaths,
    ItemActionMenu: {
      ...state,
      create: () => ({ update: state.createUpdate() }),
    },
    Toast: await import("../../../packages/ui/src/toast-state.ts"),
  };
});
import { ItemActionMenu } from "@orumai/ui";
import { initial, Message, update } from "./links.ts";

const link = { id: "new-link", url: "https://example.com", savedAt: 2 };

const openedCreation = (model = initial) =>
  update(model, Message.OpenedCreate()).model;

const submittedCreation = (model = initial) => {
  const edited = update(
    openedCreation(model),
    Message.EditedCreateUrl({ url: " example.com/ " }),
  ).model;
  return update(edited, Message.SubmittedCreate());
};

it("saves from an unloaded screen and still loads the full link list on first visit", () => {
  const { model: pending, commands } = submittedCreation();
  expect(commands).toHaveLength(1);
  expect(update(pending, Message.SubmittedCreate()).commands).toBeUndefined();
  const { model: saved, outMessage } = update(
    pending,
    Message.Saved({ request: pending.request!.id, link, sequence: 3 }),
  );
  expect(outMessage?._tag).toBe("Created");
  expect(saved.creation).toBeNull();
  expect(saved.records).toBeNull();
  expect(update(saved, Message.Requested()).model.replica).not.toBeNull();
});

it("updates a loaded list and closes the dialog after saving", () => {
  const older = { id: "older-link", url: "https://example.org", savedAt: 1 };
  const { model: pending, commands } = submittedCreation({
    ...initial,
    records: [older],
  });
  expect(commands?.[0]?.args).toMatchObject({ url: link.url });
  const message = Message.Saved({
    request: pending.request!.id,
    link,
    sequence: 3,
  });
  const { model: saved, outMessage } = update(pending, message);
  expect(saved.records).toEqual([link, older]);
  expect(saved.creation).toBeNull();
  expect(outMessage?._tag).toBe("Created");
  expect(update(saved, message).outMessage).toBeUndefined();
});

it("deletes the open menu's link after reordering and focuses the surviving neighbor", () => {
  const older = { id: "older-link", url: "https://example.org", savedAt: 1 };
  const dispatchMenu = (
    model: typeof initial,
    message: typeof ItemActionMenu.Message.Type,
  ) => update(model, Message.GotActionMenu({ message }));
  const { model: opened } = dispatchMenu(
    { ...initial, records: [older, link] },
    ItemActionMenu.Message.GotMenu({
      key: older.id,
      message: { _tag: "Opened" },
    }),
  );
  const reordered = { ...opened, records: [link, older] };
  const selectDelete = (key: string) =>
    ItemActionMenu.Message.GotMenu({
      key,
      message: { _tag: "SelectedItem", item: "delete" },
    });
  expect(dispatchMenu(reordered, selectDelete(link.id)).model.actions).toBe(
    opened.actions,
  );
  const { model: pending } = dispatchMenu(reordered, selectDelete(older.id));
  expect(pending.request?.linkId).toBe(older.id);
  expect(pending.actions.row?.menu.isOpen).toBe(false);

  const { model: deleted, commands } = update(
    pending,
    Message.Deleted({
      request: pending.request!.id,
      id: older.id,
      sequence: 3,
    }),
  );
  expect(deleted.records).toEqual([link]);
  expect(deleted.actions.row).toBeNull();
  expect(commands?.[0]?.args).toEqual({
    neighborId: link.id,
  });
});

it("keeps HTTP results across an older snapshot and removes them after Sync confirms deletion", () => {
  const entered = update(initial, Message.Requested()).model;
  const replica = entered.replica!;
  const { model: pending } = submittedCreation(entered);
  const older = { ...link, id: "older-link", savedAt: 1 };
  const saved = update(
    pending,
    Message.Saved({
      request: pending.request!.id,
      link,
      sequence: 4,
    }),
  ).model;
  expect(saved.records).toEqual([link]);

  const restored = update(
    saved,
    Message.ReplicaChanged({
      replica,
      snapshot: { sequence: 2, links: [older] },
    }),
  ).model;
  expect(restored.records).toEqual([link, older]);

  const confirmed = update(
    restored,
    Message.ReplicaChanged({
      replica,
      snapshot: { sequence: 4, links: [link, older] },
    }),
  ).model;
  expect(confirmed.records).toEqual([link, older]);
  expect(confirmed.httpChanges).toEqual([]);

  const removed = update(
    confirmed,
    Message.ReplicaChanged({
      replica,
      snapshot: { sequence: 5, links: [older] },
    }),
  ).model;
  expect(removed.records).toEqual([older]);
  expect(
    update(
      removed,
      Message.ReplicaChanged({
        replica,
        snapshot: { sequence: 4, links: [link, older] },
      }),
    ).model,
  ).toBe(removed);
});
