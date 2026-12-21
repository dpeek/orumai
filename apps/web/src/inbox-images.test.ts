import { expect, it } from "@effect/vitest";
import { vi } from "vitest";
// Exercise the installed menu state machine without compiling UI styles.
vi.mock("@orumai/ui", async () => {
  const Dialog = await import("../../../packages/ui/src/dialog-state.ts");
  const Popover = await import("../../../packages/ui/src/popover-state.ts");
  const rowMenu =
    await import("../../../packages/ui/src/item-action-menu-state.ts");
  const dropdown =
    await import("../../../packages/ui/src/dropdown-menu-state.ts");
  const menu = {
    ...dropdown,
    create: () => ({ update: dropdown.createUpdate() }),
  };
  const { trashIconPaths } = await import("../../../packages/ui/src/icons.ts");
  return {
    trashIconPaths,
    Dialog,
    DropdownMenu: menu,
    ItemActionMenu: {
      ...rowMenu,
      create: () => ({ update: rowMenu.createUpdate() }),
    },
    Popover,
  };
});
import { DropdownMenu } from "@orumai/ui";
import {
  initial,
  Message,
  messageToolOptions,
  update,
  type Model,
} from "./inbox.ts";

import * as Tools from "./inbox-message-tools.ts";

const id = "0-8199999999990-00000000-0000-4000-8000-000000000000.eml";
const remoteImages = { available: 1, blocked: 1, loaded: 0, unavailable: 0 };
const entry = {
  id,
  from: "sender@example.com",
  to: "me@example.com",
  subject: "Newsletter",
  receivedAt: 1,
  text: "Plain body",
  html: "<p>Formatted body</p>",
  preview: "complete" as const,
  remoteImages,
};
const opened = () =>
  update(
    {
      ...initial,
      active: { id, folder: "inbox" },
      selected: id,
      entryRequest: "body-request",
    },
    Message.LoadedEntry({ request: "body-request", entry }),
  );
const tool = (model: Model, message: Tools.Message) =>
  Message.GotMessageTools({
    key: Tools.targetKey(messageToolOptions(model)!.target),
    message,
  });
const action = (model: Model, item: string) =>
  tool(
    model,
    Tools.Message.Menu({
      message: DropdownMenu.Message.SelectedItem({ item }),
    }),
  );

it("loads images explicitly and keeps the current read state when they arrive", () => {
  const openedMessage = opened();
  expect(openedMessage.model.entry?.html).toBe(entry.html);
  expect(openedMessage.commands).toBeUndefined();
  const result = update(
    openedMessage.model,
    action(openedMessage.model, "loadImages"),
  );
  expect(result.commands?.[0]?.args).toMatchObject({
    id,
    includeBlocked: false,
  });
  const complete = update(
    { ...result.model, entry: { ...entry, unread: false } },
    tool(
      result.model,
      Tools.Message.ImagesLoaded({
        request: result.model.messageTools.imageRequest!,
        html: "<p>With image</p>",
        remoteImages: { ...remoteImages, loaded: 1 },
      }),
    ),
  );
  expect(complete.model.entry).toMatchObject({
    html: "<p>With image</p>",
    unread: false,
  });
});

it("switches between plain and formatted views through the menu and resets for another message", () => {
  let model = opened().model;
  model = update(model, action(model, "togglePlainText")).model;
  expect(model.messageTools.showPlainText).toBe(true);
  model = update(model, action(model, "togglePlainText")).model;
  expect(model.messageTools.showPlainText).toBe(false);
  model = update(model, action(model, "togglePlainText")).model;
  const switched = update(
    model,
    Message.ToggledMessage({ id: id.replace("9990", "9991"), folder: "inbox" }),
  ).model;
  expect(switched.messageTools.showPlainText).toBe(false);
  expect(switched.messageTools.imageRequest).toBeNull();
  const late = update(
    switched,
    tool(
      model,
      Tools.Message.ImagesLoaded({
        request: model.messageTools.imageRequest!,
        html: "Old message",
        remoteImages,
      }),
    ),
  );
  expect(late.model).toBe(switched);
});

it("only loads blocked images through the explicit menu action and ignores duplicate requests", () => {
  const model = opened().model;
  const result = update(model, action(model, "loadBlockedImages"));
  expect(
    result.commands?.some(
      (command) =>
        command.args &&
        "includeBlocked" in command.args &&
        command.args.includeBlocked,
    ),
  ).toBe(true);
  expect(
    update(result.model, action(model, "loadBlockedImages")).commands,
  ).toBeUndefined();
  expect(result.model.entry?.html).toBe(entry.html);
});

it("opens Trash messages directly without loading a conversation or changing read state", () => {
  const opened = update(initial, Message.Opened({ folder: "trash", id }));
  expect(opened.model.threadRequest).toBeNull();
  expect(
    opened.commands?.some(
      (command) =>
        command.args && "trash" in command.args && command.args.trash,
    ),
  ).toBe(true);
  const loaded = update(
    opened.model,
    Message.LoadedEntry({
      request: opened.model.entryRequest!,
      entry: { ...entry, unread: true },
    }),
  );
  expect(loaded.model.readRequests).toEqual({});
  expect(loaded.model.entry).toMatchObject({ unread: true });
  expect(loaded.commands).toBeUndefined();
  const restoring = update(loaded.model, action(loaded.model, "restore"));
  expect(restoring.model.recovery.restoring).toBe(id);
  const stale = update(
    restoring.model,
    Message.GotRecoveryMessage({
      message: { _tag: "Restored", request: "stale", id },
    }),
  );
  expect(stale.model.selected).toBe(id);
  const restored = update(
    restoring.model,
    Message.GotRecoveryMessage({
      message: {
        _tag: "Restored",
        request: restoring.model.recovery.request!,
        id,
      },
    }),
  );
  expect(restored.model.selected).toBeNull();
  expect(restored.model.entry).toBeNull();
  expect(restored.model.recovery.request).toBeNull();
  expect(restored.model.listRefreshQueued).toBe(true);
});
