import { describe, expect, it } from "@effect/vitest";
import { toastTimeout } from "@orumai/ui/toast-entry";
import { vi } from "vitest";
vi.mock("@orumai/ui", async () => {
  const Dialog = await import("../../../packages/ui/src/dialog-state.ts");
  const Popover = await import("../../../packages/ui/src/popover-state.ts");
  const rowMenu =
    await import("../../../packages/ui/src/item-action-menu-state.ts");
  const { trashIconPaths, noiseIconPath } =
    await import("../../../packages/ui/src/icons.ts");
  const dropdown =
    await import("../../../packages/ui/src/dropdown-menu-state.ts");
  const menu = {
    ...dropdown,
    create: () => ({ update: dropdown.createUpdate() }),
  };
  return {
    trashIconPaths,
    noiseIconPath,
    Dialog,
    DropdownMenu: menu,
    ItemActionMenu: {
      ...rowMenu,
      create: () => ({ update: rowMenu.createUpdate() }),
    },
    Popover,
  };
});
import { DropdownMenu, ItemActionMenu } from "@orumai/ui";
import * as Inbox from "./inbox.ts";
import * as Filters from "./inbox-filters.ts";
import * as Compose from "./inbox-compose.ts";
import * as Reply from "./inbox-inline-reply.ts";
import * as Recovery from "./inbox-recovery.ts";
import * as Notifications from "./notifications.ts";
import type { ConversationSummary } from "./inbox-contract.ts";

const first = "0-8199999999990-00000000-0000-4000-8000-000000000000.eml";
const second = first.replace("9990", "9991");

describe("desktop Mail layout", () => {
  const selected = {
    ...Inbox.initial,
    folder: "archive" as const,
    selected: first,
    list: { address: null, cursor: "next", messages: [] },
    layout: { wide: true, split: false },
  };

  it("keeps the mailbox and reader state when toggling or resizing", () => {
    const toggled = Inbox.update(selected, Inbox.Message.ToggledSplitView());
    expect(toggled.model).toEqual({
      ...selected,
      layout: { wide: true, split: true },
    });
    expect(toggled.commands?.[0]?.args).toEqual({
      key: "orumai.mail.splitView",
      split: true,
    });

    const narrowed = Inbox.update(
      toggled.model,
      Inbox.Message.ChangedLayoutWidth({ wide: false }),
    );
    expect(narrowed.model).toEqual({
      ...toggled.model,
      layout: { wide: false, split: true },
    });
    expect(narrowed.commands).toBeUndefined();
    expect(
      Inbox.update(narrowed.model, Inbox.Message.ToggledSplitView()).model,
    ).toBe(narrowed.model);
    expect(
      Inbox.update(
        narrowed.model,
        Inbox.Message.ChangedLayoutWidth({ wide: true }),
      ).model,
    ).toEqual(toggled.model);
  });

  it("retains the layout preference across mailbox navigation", () => {
    const split = Inbox.update(
      selected,
      Inbox.Message.ToggledSplitView(),
    ).model;
    const next = Inbox.update(
      split,
      Inbox.Message.Opened({ folder: "all", id: first }),
    );
    expect(next.model.layout).toEqual(split.layout);
    expect(next.model.folder).toBe("all");
    expect(next.model.selected).toBe(first);
  });

  it("accepts filters and pagination while the selected conversation is open in split view", () => {
    const split = Inbox.update(
      selected,
      Inbox.Message.ToggledSplitView(),
    ).model;
    const filter = Inbox.Message.GotFiltersMessage({
      message: Filters.Message.SelectedStatus({ status: "unread" }),
    });
    const more = Inbox.Message.RequestedMore({
      folder: "archive",
      cursor: "next",
    });
    expect(Inbox.update(selected, filter).model).toBe(selected);
    expect(Inbox.update(selected, more).model).toBe(selected);
    expect(Inbox.update(split, more).model.listRequest?.cursor).toBe("next");

    const filtered = Inbox.update(split, filter).model;
    expect(filtered.filters.selection.status).toBe("unread");
    expect(filtered.selected).toBe(first);
    expect(filtered.listRequest?.cursor).toBeNull();
    expect(
      Inbox.update(filtered, Inbox.Message.ChangedLayoutWidth({ wide: false }))
        .model.filters.selection.status,
    ).toBe("unread");
  });

  it("retains the list and selection on a failed refresh and retries only the list", () => {
    const refresh = Inbox.update(
      selected,
      Inbox.Message.Opened({ id: first, folder: "archive", refresh: true }),
    ).model;
    expect(refresh.listRequest?.background).toBe(true);
    expect(refresh.list).toBe(selected.list);
    expect(refresh.selected).toBe(first);
    const failed = Inbox.update(
      refresh,
      Inbox.Message.ListFailed({ request: refresh.listRequest!.id }),
    ).model;
    expect(failed.listError?.background).toBe(true);
    expect(failed.list).toBe(selected.list);
    const retry = Inbox.update(failed, Inbox.Message.RetriedList());
    expect(retry.model.listRequest?.background).toBe(true);
    expect(retry.model.selected).toBe(first);
    expect(retry.commands?.map(({ name }) => name)).toEqual(["LoadInboxList"]);
  });
});

it("uses the current row's incoming messages for consecutive read actions", () => {
  const third = first.replace("9990", "9992");
  const summary = (
    id: string,
    unreadIncomingIds: readonly string[],
  ): typeof ConversationSummary.Type => ({
    id,
    latestIncomingId: id,
    unreadIncomingIds,
    unreadCount: unreadIncomingIds.length,
    archived: false,
    from: "sender@example.test",
    subject: id,
    lastMessageAt: 1,
    messageCount: unreadIncomingIds.length || 1,
    participants: [],
    profiles: [],
  });
  const firstRow = summary(first, [first, third]);
  const secondRow = summary(second, []);
  const act = (model: typeof Inbox.initial, key: string) => {
    const opened = Inbox.update(
      model,
      Inbox.Message.GotRowMenuMessage({
        message: ItemActionMenu.Message.GotMenu({
          key,
          message: DropdownMenu.Message.Opened(),
        }),
      }),
    );
    return Inbox.update(
      opened.model,
      Inbox.Message.GotRowMenuMessage({
        message: ItemActionMenu.Message.GotMenu({
          key,
          message: DropdownMenu.Message.SelectedItem({
            item: "toggleUnread",
          }),
        }),
      }),
    );
  };
  const read = act(
    {
      ...Inbox.initial,
      list: { messages: [firstRow, secondRow], cursor: null, address: null },
    },
    first,
  );
  expect(read.model.readRequests[first]?.unread).toBe(false);
  expect(read.model.readRequests[third]?.unread).toBe(false);
  expect(read.model.readRequests[second]).toBeUndefined();

  const unread = act(
    {
      ...read.model,
      list: { ...read.model.list!, messages: [secondRow, firstRow] },
    },
    second,
  );
  expect(unread.model.readRequests[second]?.unread).toBe(true);
  expect(unread.model.readRequests[first]).toBe(read.model.readRequests[first]);
  expect(unread.model.selected).toBeNull();
});

const applyOutcome = (
  out: Inbox.OutMessage | undefined,
  model = Notifications.init(),
) => {
  if (out?._tag === "Notify")
    return Notifications.show(model, out.notification);
  if (out?._tag === "DismissNotification")
    return Notifications.dismiss(model, out.key);
  throw new Error("Expected notification outcome");
};
const notification = (out: Inbox.OutMessage | undefined) => {
  if (out?._tag !== "Notify")
    throw new Error("Expected a visible notification");
  return out.notification;
};
const click = (model: Notifications.Model, id: string) =>
  Notifications.update(
    model,
    Notifications.Message.Activated({ generation: model.generation, id }),
  );
const deletion = (id: string, request: string) =>
  Inbox.update(
    {
      ...Inbox.initial,
      deleteRequest: { id, request, folder: "inbox" },
    },
    Inbox.Message.DeletedEntry({ id, request }),
  );

it("clears the conversation Undo when another member restores the batch", () => {
  const batchId = "00000000-0000-4000-8000-000000000001";
  const deleted = Inbox.update(
    {
      ...Inbox.initial,
      deleteRequest: {
        id: first,
        request: "delete",
        folder: "inbox",
        conversationView: "inbox",
      },
    },
    Inbox.Message.DeletedEntry({
      id: first,
      request: "delete",
      conversation: { batchId, ids: [first, second] },
    }),
  );
  const restored = Inbox.update(
    {
      ...deleted.model,
      folder: "trash",
      recovery: { request: "restore", restoring: second, batchId },
    },
    Inbox.Message.GotRecoveryMessage({
      message: Recovery.Message.Restored({
        request: "restore",
        id: second,
        members: { ids: [first, second] },
      }),
    }),
  );
  const queued = applyOutcome(deleted.outMessage);
  expect(queued.entries).toHaveLength(1);
  expect(applyOutcome(restored.outMessage, queued).entries).toEqual([]);
});
const compose = (): typeof Inbox.Model.Type => ({
  ...Inbox.initial,
  compose: {
    ...Compose.initial,
    from: "me@example.com",
    request: "send",
    body: { text: "Draft", html: "<p>Draft</p>" },
  },
});

it("keeps compose validation inline and preserves a failed send draft without duplicate inline feedback", () => {
  const state = compose();
  const invalid = Inbox.update(
    state,
    Inbox.Message.GotComposeMessage({
      message: Compose.Message.Failed({
        request: "send",
        error: "Enter valid recipients.",
      }),
    }),
  );
  expect(invalid.model.compose.error).toBe("Enter valid recipients.");
  expect(invalid.outMessage).toBeUndefined();
  const failed = Inbox.update(
    state,
    Inbox.Message.GotComposeMessage({
      message: Compose.Message.SendFailed({
        request: "send",
        error: "Could not confirm whether the email was sent.",
      }),
    }),
  );
  expect(failed.model.compose.body).toEqual(state.compose.body);
  expect(failed.model.compose.from).toBe(state.compose.from);
  expect(failed.model.compose.error).toBeNull();
  expect(notification(failed.outMessage).variant).toBe("Error");
  expect(notification(failed.outMessage).action).toBeUndefined();
});

it.each([
  [true, null, "Success"],
  [false, null, "Warning"],
  [true, "failed", "Warning"],
  [true, "new-mail", "Info"],
] as const)(
  "reports sent outcome saved=%s completion=%s without offering resend",
  (saved, completion, variant) => {
    const message = Inbox.Message.GotComposeMessage({
      message: Compose.Message.Sent({
        request: "send",
        saved,
        completion,
        sentId: null,
      }),
    });
    const result = Inbox.update(compose(), message);
    expect(result.model.compose.from).toBeNull();
    const [toast] = Notifications.toastEntries(applyOutcome(result.outMessage));
    expect(toast!.variant).toBe(variant);
    expect(toast!.title).toContain("Email sent.");
    if (!saved)
      expect(toast!.title).toContain("Could not save a copy in Sent.");
    if (completion === "failed")
      expect(toast!.title).toContain("Could not mark the conversation done.");
    expect(toast!.actionLabel).toBeUndefined();
    expect(toastTimeout(toast!)).toBe(variant === "Warning" ? 0 : 4000);
    expect(Inbox.update(result.model, message).outMessage).toBeUndefined();
    expect(Inbox.update(Inbox.initial, message).outMessage).toBeUndefined();
  },
);

it("reports reply failures and success after navigation while retaining the original failed draft", () => {
  const state: typeof Inbox.Model.Type = {
    ...Inbox.initial,
    selected: second,
    quickReply: {
      ...Reply.initial,
      anchor: first,
      target: first,
      request: "reply",
      text: "Original draft",
    },
  };
  const failure = Inbox.Message.GotQuickReplyMessage({
    message: Reply.Message.Failed({
      request: "reply",
      error: "Unconfirmed send",
    }),
  });
  const failed = Inbox.update(state, failure);
  expect(failed.model.quickReply).toMatchObject({
    text: "Original draft",
    target: first,
  });
  expect(notification(failed.outMessage).title).toBe("Unconfirmed send");
  expect(Inbox.update(failed.model, failure).outMessage).toBeUndefined();
  const result = Inbox.update(
    state,
    Inbox.Message.GotQuickReplyMessage({
      message: Reply.Message.Sent({
        request: "reply",
        saved: false,
        completion: null,
        sentId: null,
      }),
    }),
  );
  expect(notification(result.outMessage).variant).toBe("Warning");
  expect(result.model.selected).toBe(second);
  expect(result.model.quickReply.text).toBe("");
});

it("routes each delete Undo to its original message after navigation and a later delete, only once", () => {
  let notifications = applyOutcome(deletion(first, "delete-one").outMessage);
  const [toast] = Notifications.toastEntries(notifications);
  const firstToast = toast!.id;
  expect(toast).toMatchObject({ durationMs: 10_000, actionLabel: "Undo" });
  notifications = applyOutcome(
    deletion(second, "delete-two").outMessage,
    notifications,
  );
  const activated = click(notifications, firstToast);
  expect(activated.outMessage).toMatchObject(
    Notifications.Action.RestoreMail({ id: first }),
  );
  expect(click(activated.model, firstToast).outMessage).toBeUndefined();
  expect(activated.model.entries.map(({ id }) => id)).not.toContain(firstToast);
  const result = Inbox.update(
    { ...Inbox.initial, folder: "sent", selected: second },
    Inbox.Message.ActivatedNotification({ action: activated.outMessage! }),
  );
  expect(result.commands?.[0]?.args).toMatchObject({ id: first });
  expect(result.model.selected).toBe(second);
  expect(result.model.recovery.restoring).toBe(first);
});

it("retains targeted Undo when another restore is running and when restoration fails", () => {
  const busy: typeof Inbox.Model.Type = {
    ...Inbox.initial,
    recovery: { request: "restore", restoring: second },
  };
  const result = Inbox.update(
    busy,
    Inbox.Message.ActivatedNotification({
      action: Notifications.Action.RestoreMail({ id: first }),
    }),
  );
  expect(result.model).toBe(busy);
  expect(result.commands).toBeUndefined();
  expect(notification(result.outMessage).action).toMatchObject(
    Notifications.Action.RestoreMail({ id: first }),
  );
  const failed = Inbox.update(
    busy,
    Inbox.Message.GotRecoveryMessage({
      message: Recovery.Message.Failed({ request: "restore" }),
    }),
  );
  expect(notification(failed.outMessage).action).toMatchObject(
    Notifications.Action.RestoreMail({ id: second }),
  );
  expect(failed.model.recovery.request).toBeNull();
  expect(
    Inbox.update(
      failed.model,
      Inbox.Message.GotRecoveryMessage({
        message: Recovery.Message.Failed({ request: "restore" }),
      }),
    ).outMessage,
  ).toBeUndefined();
});

it("silently clears deletion Undo after restore and rejects mismatched restore responses", () => {
  const queued = applyOutcome(deletion(first, "delete").outMessage);
  const toastId = queued.entries[0]!.id;
  const state: typeof Inbox.Model.Type = {
    ...Inbox.initial,
    recovery: { request: "restore", restoring: first },
  };
  const mismatch = Inbox.update(
    state,
    Inbox.Message.GotRecoveryMessage({
      message: Recovery.Message.Restored({ request: "restore", id: second }),
    }),
  );
  expect(mismatch.model.recovery).toBe(state.recovery);
  expect(mismatch.outMessage).toBeUndefined();
  const restored = Inbox.update(
    state,
    Inbox.Message.GotRecoveryMessage({
      message: Recovery.Message.Restored({ request: "restore", id: first }),
    }),
  );
  const notifications = applyOutcome(restored.outMessage, queued);
  expect(notifications.entries).toEqual([]);
  expect(applyOutcome(restored.outMessage).entries).toEqual([]);
  expect(click(notifications, toastId).outMessage).toBeUndefined();
});

it.each([true, false])(
  "keeps archive failures visible but clears them quietly after success (archived=%s)",
  (archived) => {
    const state: typeof Inbox.Model.Type = {
      ...Inbox.initial,
      archiveRequest: {
        id: first,
        request: "archive",
        folder: "inbox",
        selected: first,
        archived,
      },
    };
    const failure = Inbox.Message.ArchiveFailed({
      request: "archive",
      error: "Could not update Archive.",
    });
    const failed = Inbox.update(state, failure);
    expect(notification(failed.outMessage).variant).toBe("Error");
    expect(notification(failed.outMessage).action).toBeUndefined();
    const queued = applyOutcome(failed.outMessage);
    const message = Inbox.Message.ArchiveChanged({ request: "archive" });
    const succeeded = Inbox.update(state, message);
    expect(succeeded.model.archiveRequest).toBeNull();
    expect(succeeded.commands?.length).toBeGreaterThan(0);
    expect(applyOutcome(succeeded.outMessage).entries).toEqual([]);
    const cleared = applyOutcome(succeeded.outMessage, queued);
    expect(cleared.entries).toEqual([]);
    expect(Inbox.update(succeeded.model, message).outMessage).toBeUndefined();
    expect(Inbox.update(failed.model, failure).outMessage).toBeUndefined();
  },
);

it("rejects wrong delete targets and clears action payloads across sign-out generations", () => {
  const state: typeof Inbox.Model.Type = {
    ...Inbox.initial,
    deleteRequest: { id: first, folder: "inbox", request: "delete" },
  };
  expect(
    Inbox.update(
      state,
      Inbox.Message.DeletedEntry({ id: second, request: "delete" }),
    ).model,
  ).toBe(state);
  const queued = applyOutcome(deletion(first, "delete").outMessage);
  const reset = Notifications.clear(queued);
  expect(reset.entries).toEqual([]);
  const stale = Notifications.update(
    reset,
    Notifications.Message.Activated({
      generation: queued.generation,
      id: queued.entries[0]!.id,
    }),
  );
  expect(stale.model).toBe(reset);
  expect(stale.outMessage).toBeUndefined();
  expect(
    Inbox.update(
      Inbox.initial,
      Inbox.Message.DeletedEntry({ request: "delete", id: first }),
    ).outMessage,
  ).toBeUndefined();
});

it("deletes the active message and preserves its subject through navigation and Undo failure", () => {
  const submitted = Inbox.update(
    {
      ...Inbox.initial,
      active: { id: first, folder: "inbox" },
      thread: {
        messages: [
          {
            id: first,
            folder: "inbox",
            from: "Alex",
            to: "Me",
            subject: "Original subject",
            timestamp: 1,
          },
        ],
      },
    },
    Inbox.Message.RequestedMessageDelete({ id: first }),
  );
  expect(submitted.commands).toContainEqual(
    expect.objectContaining({
      args: expect.objectContaining({ id: first, folder: "inbox" }),
    }),
  );
  const duplicate = Inbox.update(
    submitted.model,
    Inbox.Message.RequestedMessageDelete({ id: first }),
  );
  expect(duplicate.model.deleteRequest).toBe(submitted.model.deleteRequest);
  const deleted = Inbox.update(
    { ...submitted.model, selected: second, thread: null },
    Inbox.Message.DeletedEntry({
      id: first,
      request: submitted.model.deleteRequest!.request,
    }),
  );
  expect(notification(deleted.outMessage).description).toBe("Original subject");
  const action = notification(deleted.outMessage).action!;
  const undo = Inbox.update(
    deleted.model,
    Inbox.Message.ActivatedNotification({ action }),
  );
  const failed = Inbox.update(
    undo.model,
    Inbox.Message.GotRecoveryMessage({
      message: Recovery.Message.Failed({
        request: undo.model.recovery.request!,
      }),
    }),
  );
  expect(notification(failed.outMessage).description).toBe("Original subject");
  expect(notification(failed.outMessage).action).toEqual(action);
});

const mailEntry = {
  id: first,
  from: "Alex <alex@example.com>",
  to: "me@example.com",
  subject: "Original message",
  receivedAt: 1,
  text: "Body",
  preview: "complete" as const,
  unread: false,
  people: {
    sender: { address: "alex@example.com", name: "Alex" },
    members: [],
  },
};
const reader = (): typeof Inbox.Model.Type => ({
  ...Inbox.initial,
  manageableMailboxIds: ["personal"],
  selected: first,
  active: { id: first, folder: "inbox" },
  entry: mailEntry,
  thread: {
    messages: [
      {
        id: first,
        mailboxId: "personal",
        from: mailEntry.from,
        to: mailEntry.to,
        subject: mailEntry.subject,
        folder: "inbox",
        timestamp: 1,
        unread: false,
      },
    ],
    senderRule: { address: "alex@example.com", priority: "automatic" },
  },
});

it.each([false, true])(
  "runs the conversation toolbar archive action once for a manageable mailbox (archived=%s)",
  (archived) => {
    const state = reader();
    const mailboxId = "personal";
    const allowed = {
      ...state,
      folder: archived ? ("archive" as const) : ("inbox" as const),
      manageableMailboxIds: [mailboxId],
      thread: {
        ...state.thread,
        archived,
        messages: [{ ...state.thread!.messages[0]!, mailboxId }],
      },
    };
    const action = Inbox.Message.RequestedConversationArchive();
    const pending = Inbox.update(allowed, action);
    expect(pending.model.archiveRequest).toMatchObject({
      id: first,
      mailboxId,
      archived: !archived,
    });
    expect(pending.commands).toHaveLength(1);
    expect(Inbox.update(pending.model, action).commands).toBeUndefined();
    for (const unavailable of [
      { ...allowed, manageableMailboxIds: [] },
      { ...allowed, folder: "sent" as const },
      { ...allowed, folder: "trash" as const },
    ]) {
      expect(Inbox.conversationArchiveTarget(unavailable)).toBeUndefined();
      expect(Inbox.update(unavailable, action).commands).toBeUndefined();
    }
  },
);

const menuAction = (item: string) =>
  Inbox.Message.GotMessageMenuMessage({
    message: DropdownMenu.Message.SelectedItem({ item }),
  });
const priorityAction = Inbox.Message.GotConversationMenuMessage({
  message: DropdownMenu.Message.SelectedItem({ item: "noise" }),
});

const confirmedRead = (
  request: string,
  unread: boolean,
  {
    id = first,
    unreadCount = Number(unread),
    unreadByPriority,
    version = 1,
  }: {
    id?: string;
    unreadCount?: number;
    unreadByPriority?: { signal: number; noise: number };
    version?: number;
  } = {},
) =>
  Inbox.Message.UpdatedReadStatus({
    request,
    id,
    status: {
      unread,
      unreadCount,
      unreadByPriority: unreadByPriority ?? { signal: unreadCount, noise: 0 },
      version,
      changed: true,
      latestIncomingId: id,
      unreadIncomingIds: unread ? [id] : [],
    },
  });

it.each([true, false])(
  "reports only explicit read-status failures after navigation (unread=%s)",
  (unread) => {
    const state = reader();
    const pending = Inbox.update(
      { ...state, entry: { ...mailEntry, unread: !unread }, thread: null },
      menuAction("toggleUnread"),
    );
    const request = pending.model.readRequests[first]!.request;
    expect(pending.model.readRequests[first]).toMatchObject({
      userInitiated: true,
      unread,
    });
    const navigated = Inbox.update(
      pending.model,
      Inbox.Message.Opened({ folder: "archive", id: second }),
    );
    const message = Inbox.Message.ReadStatusFailed({ request, id: first });
    const failed = Inbox.update(navigated.model, message);
    expect(notification(failed.outMessage)).toMatchObject({
      variant: "Error",
      description: "Original message",
    });
    expect(notification(failed.outMessage).title).toContain(
      unread ? "mark email unread" : "mark email read",
    );
    expect(failed.model.readFailed).toBeNull();
    expect(failed.model.selected).toBe(second);
    expect(Inbox.update(failed.model, message).outMessage).toBeUndefined();
    expect(Inbox.update(Inbox.initial, message).outMessage).toBeUndefined();
    const success = Inbox.update(pending.model, confirmedRead(request, unread));
    expect(success.model.entry).toMatchObject({ unread });
    const queued = applyOutcome(failed.outMessage);
    expect(applyOutcome(success.outMessage).entries).toEqual([]);
    expect(applyOutcome(success.outMessage, queued).entries).toEqual([]);
  },
);

it("keeps automatic mark-read failures inline and ignores mismatched or old completions", () => {
  const loaded = Inbox.update(
    { ...reader(), entryRequest: "load" },
    Inbox.Message.LoadedEntry({
      request: "load",
      entry: { ...mailEntry, unread: true },
    }),
  );
  const request = loaded.model.readRequests[first]!.request;
  expect(loaded.model.readRequests[first]!.userInitiated).toBe(false);
  expect(loaded.outMessage).toBeUndefined();
  for (const message of [
    Inbox.Message.ReadStatusFailed({ request, id: second }),
    Inbox.Message.ReadStatusFailed({ request: "old", id: first }),
    confirmedRead("old", true),
  ])
    expect(Inbox.update(loaded.model, message)).toEqual({
      model: loaded.model,
    });
  const failed = Inbox.update(
    loaded.model,
    Inbox.Message.ReadStatusFailed({ request, id: first }),
  );
  expect(failed.model.readFailed).toBe(first);
  expect(failed.outMessage).toBeUndefined();
  const saved = Inbox.update(loaded.model, confirmedRead(request, false));
  expect(applyOutcome(saved.outMessage).entries).toEqual([]);
  expect(saved.model.entry).toMatchObject({ unread: false });
  const manualRetry = Inbox.update(failed.model, menuAction("toggleUnread"));
  expect(manualRetry.model.readFailed).toBeNull();
  expect(manualRetry.model.readRequests[first]!.userInitiated).toBe(true);
});

it("inserts a newly unread conversation in place and only catches up for other versions", () => {
  const state = reader();
  const summary: typeof ConversationSummary.Type = {
    id: first,
    latestIncomingId: first,
    unreadIncomingIds: [],
    unreadCount: 0,
    archived: false,
    from: mailEntry.from,
    subject: mailEntry.subject,
    lastMessageAt: 1,
    messageCount: 1,
    participants: [],
    profiles: [],
  };
  const pending = Inbox.update(
    {
      ...state,
      liveVersion: 41,
      unreadSummary: {
        unreadCount: 7,
        unreadByPriority: { signal: 2, noise: 5 },
        version: 41,
      },
      list: { address: null, cursor: "next", messages: [] },
      filters: {
        ...state.filters,
        selection: { ...state.filters.selection, status: "unread" },
      },
      thread: { ...state.thread!, summary },
    },
    menuAction("toggleUnread"),
  ).model;
  expect(Inbox.visibleUnreadCount(pending)).toBe(7);
  expect(Inbox.visibleUnreadCount({ ...pending, readOnly: true })).toBe(8);
  const request = pending.readRequests[first]!.request;
  const live = (version: number) =>
    Inbox.Message.LiveChanged({ version, refreshView: true });
  const signaled = Inbox.update(pending, live(42));
  expect(signaled.commands).toBeUndefined();
  const saved = Inbox.update(
    signaled.model,
    confirmedRead(request, true, { unreadCount: 11, version: 42 }),
  );
  expect(saved.commands).toEqual([]);
  expect(saved.model.list?.cursor).toBe("next");
  expect(saved.model.list?.messages).toMatchObject([
    { id: first, unreadCount: 1 },
  ]);
  expect(saved.model.thread?.messages[0]?.unread).toBe(true);
  expect(saved.model.entry).toMatchObject({ unread: true });
  expect(Inbox.visibleUnreadCount(saved.model)).toBe(11);
  expect(saved.model.unreadSummary.unreadByPriority).toEqual({
    signal: 11,
    noise: 0,
  });
  expect(Inbox.update(saved.model, live(42)).model).toBe(saved.model);
  expect(
    Inbox.update(
      saved.model,
      Inbox.Message.ReadStatusFailed({ request, id: first }),
    ).model,
  ).toBe(saved.model);
  const caughtUp = Inbox.update(saved.model, live(43));
  expect(caughtUp.model.listRequest).not.toBeNull();
  expect(caughtUp.model.threadRequest).not.toBeNull();
  expect(caughtUp.model.unreadRequest).not.toBeNull();
});

it("keeps the newest unread split through delayed read responses and failed writes", () => {
  const initialSummary = {
    unreadCount: 3,
    unreadByPriority: { signal: 1, noise: 2 },
    version: 10,
  };
  const state = Inbox.update(
    { ...reader(), unreadSummary: initialSummary },
    Inbox.Message.RefreshedUnread(),
  ).model;
  const pending = Inbox.update(state, menuAction("toggleUnread")).model;
  const request = pending.readRequests[first]!.request;
  const newerSummary = {
    unreadCount: 4,
    unreadByPriority: { signal: 0, noise: 4 },
    version: 12,
  };
  const newer = Inbox.update(
    pending,
    Inbox.Message.LoadedUnread({
      request: pending.unreadRequest!,
      ...newerSummary,
    }),
  ).model;
  const stale = Inbox.update(
    newer,
    confirmedRead(request, true, { unreadCount: 4, version: 11 }),
  ).model;
  expect(stale.unreadSummary).toEqual(newerSummary);

  const retry = Inbox.update(stale, menuAction("toggleUnread")).model;
  const failed = Inbox.update(
    retry,
    Inbox.Message.ReadStatusFailed({
      id: first,
      request: retry.readRequests[first]!.request,
    }),
  );
  expect(notification(failed.outMessage).variant).toBe("Error");
  expect(failed.model.unreadSummary).toEqual(newerSummary);
  const refreshed = Inbox.update(
    failed.model,
    Inbox.Message.LoadedUnread({
      request: failed.model.unreadRequest!,
      ...initialSummary,
    }),
  ).model;
  expect(refreshed.unreadSummary).toEqual(newerSummary);
  const retried = Inbox.update(refreshed, menuAction("toggleUnread")).model;
  const saved = Inbox.update(
    retried,
    confirmedRead(retried.readRequests[first]!.request, false, {
      unreadCount: 3,
      unreadByPriority: { signal: 0, noise: 3 },
      version: 13,
    }),
  ).model;
  expect(saved.unreadSummary).toEqual({
    unreadCount: 3,
    unreadByPriority: { signal: 0, noise: 3 },
    version: 13,
  });
});

it("silently clears an explicit read failure when reopening successfully marks the message read", () => {
  const unreadEntry = { ...mailEntry, unread: true };
  const pending = Inbox.update(
    { ...reader(), entry: unreadEntry, thread: null },
    menuAction("toggleUnread"),
  );
  const failed = Inbox.update(
    pending.model,
    Inbox.Message.ReadStatusFailed({
      request: pending.model.readRequests[first]!.request,
      id: first,
    }),
  );
  const queued = applyOutcome(failed.outMessage);
  const reopened = Inbox.update(
    { ...failed.model, entryRequest: "reopen" },
    Inbox.Message.LoadedEntry({ request: "reopen", entry: unreadEntry }),
  );
  expect(reopened.model.readRequests[first]!.userInitiated).toBe(false);
  const saved = Inbox.update(
    reopened.model,
    confirmedRead(reopened.model.readRequests[first]!.request, false),
  );
  expect(saved.model.entry).toMatchObject({ unread: false });
  const cleared = applyOutcome(saved.outMessage, queued);
  expect(cleared.entries).toEqual([]);
});

it("keeps sender priority failures tied to the original sender after navigation and successful retries quiet", () => {
  const pending = Inbox.update(reader(), priorityAction);
  const request = pending.model.senderRuleRequest!.request;
  const failedMessage = Inbox.Message.SenderRuleFailed({ request });
  const savedMessage = Inbox.Message.SenderRuleSaved({ request });
  const navigated = Inbox.update(
    pending.model,
    Inbox.Message.Opened({ folder: "archive", id: second }),
  ).model;
  const failed = Inbox.update(navigated, failedMessage);
  expect(notification(failed.outMessage)).toMatchObject({
    variant: "Error",
    description: "alex@example.com",
  });
  expect(notification(failed.outMessage).title).toContain("priority");
  expect(failed.model.selected).toBe(second);
  expect(Inbox.update(failed.model, failedMessage).outMessage).toBeUndefined();
  expect(Inbox.update(failed.model, savedMessage).outMessage).toBeUndefined();
  expect(Inbox.update(Inbox.initial, failedMessage).outMessage).toBeUndefined();
  expect(Inbox.update(Inbox.initial, savedMessage).outMessage).toBeUndefined();
  const saved = Inbox.update(navigated, savedMessage);
  expect(applyOutcome(saved.outMessage).entries).toEqual([]);
  const queue = applyOutcome(failed.outMessage);
  expect(applyOutcome(saved.outMessage, queue).entries).toEqual([]);
  expect(saved.model.selected).toBe(second);
});

it("tracks independent read-status requests and leaves unrelated errors untouched", () => {
  const firstPending = Inbox.update(reader(), menuAction("toggleUnread")).model;
  const secondPending = Inbox.update(
    {
      ...firstPending,
      active: { id: second, folder: "inbox" },
      entry: { ...mailEntry, id: second, subject: "Other message" },
      thread: null,
    },
    menuAction("toggleUnread"),
  ).model;
  const failedFirst = Inbox.update(
    secondPending,
    Inbox.Message.ReadStatusFailed({
      request: secondPending.readRequests[first]!.request,
      id: first,
    }),
  );
  const failedSecond = Inbox.update(
    failedFirst.model,
    Inbox.Message.ReadStatusFailed({
      request: secondPending.readRequests[second]!.request,
      id: second,
    }),
  );
  const queue = applyOutcome(
    failedSecond.outMessage,
    applyOutcome(failedFirst.outMessage),
  );
  expect(queue.entries).toHaveLength(2);
  expect(notification(failedFirst.outMessage).key).not.toBe(
    notification(failedSecond.outMessage).key,
  );
  expect(notification(failedSecond.outMessage).description).toBe(
    "Other message",
  );
});
