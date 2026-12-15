import { expect, it } from "@effect/vitest";
import { Schema } from "effect";
import { defaultToastLimit, toastTimeout } from "@orumai/ui/toast-entry";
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
  };
});
import * as Notifications from "./notifications.ts";
import * as Links from "./links.ts";

const link = { id: "link-one", url: "https://example.com", savedAt: 1 };
const ready = (): Links.Model => ({
  ...Links.initial,
  fallback: { links: [link], itemVersion: 1 },
});
const editedCreation = (url: string) =>
  Links.update(
    Links.update(ready(), Links.Message.OpenedCreate()).model,
    Links.Message.EditedCreateUrl({ url }),
  ).model;
const submitting = () =>
  Links.update(editedCreation("example.org"), Links.Message.SubmittedCreate());
const applyOutcome = (
  out: Links.OutMessage | undefined,
  model = Notifications.init(),
) => {
  if (out?._tag === "Notify")
    return Notifications.show(model, out.notification);
  if (out?._tag === "DismissNotification")
    return Notifications.dismiss(model, out.key);
  throw new Error("Expected a notification outcome");
};

it("keeps validation and load failures inline without emitting a toast", () => {
  const invalid = Links.update(
    editedCreation("javascript:alert(1)"),
    Links.Message.SubmittedCreate(),
  );
  expect(invalid.model.creation?.validationError).toContain(
    "valid HTTP or HTTPS URL",
  );
  expect(invalid.outMessage).toBeUndefined();
  expect(invalid.commands).toBeUndefined();
  const loading = Links.update(
    Links.initial,
    Links.Message.Source({ failed: true }),
  );
  const failed = Links.update(
    loading.model,
    Links.Message.LoadedFallback({ load: loading.model.load!, snapshot: null }),
  );
  expect(failed.model.loadError).toBe("Could not load links. Try again.");
  expect(failed.outMessage).toBeUndefined();
  expect(
    Links.update(failed.model, Links.Message.Retried()).model.load,
  ).not.toBe(loading.model.load);
});

it("preserves the dialog draft and shows save failures without emitting a toast", () => {
  const saving = submitting();
  const error = "Could not confirm the save. Reload to check your links.";
  const failure = Links.update(
    saving.model,
    Links.Message.Failed({ request: saving.model.request!.id, error }),
  );
  expect(failure.model.creation).toEqual({
    url: "example.org",
    validationError: null,
    saveError: error,
  });
  expect(failure.outMessage).toBeUndefined();
  const retry = Links.update(failure.model, Links.Message.SubmittedCreate());
  expect(retry.model.creation?.saveError).toBeNull();
  const saved = Links.update(
    retry.model,
    Links.Message.Saved({
      request: retry.model.request!.id,
      link,
      itemVersion: 3,
    }),
  );
  expect(saved.model.creation).toBeNull();
});

it("retains a link on delete failure and only removes the matching target", () => {
  const deleting = Links.update(
    ready(),
    Links.Message.RequestedDeletion({ id: link.id }),
  );
  const request = deleting.model.request!.id;
  expect(
    Links.update(
      deleting.model,
      Links.Message.Deleted({ request, id: "another-link", itemVersion: 3 }),
    ).model,
  ).toBe(deleting.model);
  const failed = Links.update(
    deleting.model,
    Links.Message.Failed({
      request,
      error: "Could not delete the link. Try again.",
    }),
  );
  expect(Links.linksFor(failed.model, null)).toEqual([link]);
  expect(applyOutcome(failed.outMessage).entries[0]?.notification.variant).toBe(
    "Error",
  );
  const retried = Links.update(
    failed.model,
    Links.Message.RequestedDeletion({ id: link.id }),
  );
  const deleted = Links.update(
    retried.model,
    Links.Message.Deleted({
      request: retried.model.request!.id,
      id: link.id,
      itemVersion: 3,
    }),
  );
  expect(Links.linksFor(deleted.model, null)).toEqual([]);
  expect(applyOutcome(deleted.outMessage).entries).toEqual([]);
  const cleared = applyOutcome(
    deleted.outMessage,
    applyOutcome(failed.outMessage),
  );
  expect(cleared.entries).toEqual([]);
});

it("ignores stale successes, failures, loads, and expired sessions", () => {
  const old = submitting();
  const request = old.model.request!.id;
  const current = submitting().model;
  for (const message of [
    Links.Message.Saved({ request, link, itemVersion: 3 }),
    Links.Message.Deleted({ request, id: link.id, itemVersion: 3 }),
    Links.Message.LoadedFallback({
      load: request,
      snapshot: { itemVersion: 3, links: [] },
    }),
    Links.Message.Failed({ request, error: "Old failure" }),
    Links.Message.SessionExpired({ request }),
  ]) {
    for (const model of [current, Links.initial]) {
      const result = Links.update(model, message);
      expect(result.model).toBe(model);
      expect(result.outMessage).toBeUndefined();
    }
  }
  const expired = Links.update(
    old.model,
    Links.Message.SessionExpired({ request }),
  );
  expect(expired.model).toBe(Links.initial);
  expect(expired.outMessage?._tag).toBe("SessionExpired");
});

it("does not start duplicate mutations while a request is running", () => {
  const { model } = submitting();
  for (const message of [
    Links.Message.SubmittedCreate(),
    Links.Message.RequestedDeletion({ id: link.id }),
    Links.Message.Retried(),
  ]) {
    expect(Links.update(model, message)).toEqual({ model });
  }
});

const error = {
  key: "links-delete",
  variant: "Error" as const,
  title: "Could not delete.",
};
const undo = {
  key: "deleted",
  variant: "Success" as const,
  title: "Email deleted.",
  action: Notifications.Action.RestoreMail({
    id: "0-8199999999990-00000000-0000-4000-8000-000000000000.eml",
  }),
};

it("coalesces repeated notifications, refreshing the timer and replacing the entire payload", () => {
  const first = Notifications.show(Notifications.init(), {
    ...undo,
    description: "Original message",
    durationMs: 10_000,
  });
  const [original] = Notifications.toastEntries(first);
  const model = Notifications.show(first, { ...error, key: undo.key });
  const entries = Notifications.toastEntries(model);
  expect(entries).toEqual([
    {
      id: original!.id,
      revision: original!.revision + 1,
      title: error.title,
      variant: "Error",
    },
  ]);
  const activated = Notifications.Message.Activated({
    generation: model.generation,
    id: original!.id,
  });
  expect(Notifications.update(model, activated)).toEqual({ model });
});

it("removes dismissed entries and ignores a late dismissal after showing the same key again", () => {
  const first = Notifications.show(Notifications.init(), error);
  const dismissed = Notifications.Message.Dismissed({
    generation: first.generation,
    id: first.entries[0]!.id,
  });
  const closed = Notifications.update(first, dismissed);
  expect(closed.model.entries).toEqual([]);
  expect(closed.outMessage).toBeUndefined();

  const next = Notifications.show(closed.model, error);
  expect(next.entries[0]!.id).not.toBe(dismissed.id);
  expect(Notifications.update(next, dismissed)).toEqual({ model: next });
});

it("clears account notifications and rejects messages from the previous generation", () => {
  const previous = Notifications.show(Notifications.init(), undo);
  const cleared = Notifications.clear(previous);
  expect(cleared.generation).toBe(previous.generation + 1);
  expect(cleared.entries).toEqual([]);
  const model = Notifications.show(cleared, undo);
  const id = model.entries[0]!.id;
  for (const message of [
    Notifications.Message.Dismissed({ generation: previous.generation, id }),
    Notifications.Message.Activated({ generation: previous.generation, id }),
  ]) {
    expect(
      Notifications.update(
        model,
        Schema.decodeUnknownSync(Notifications.Message)(message),
      ),
    ).toEqual({ model });
  }
});

it("coalesces deployments and keeps the reload action available after activation", () => {
  const notification = {
    key: "task-deployment",
    variant: "Success" as const,
    title: "Deployed: First task",
    action: Notifications.Action.ReloadApp(),
  };
  const first = Notifications.show(Notifications.init(), notification);
  const model = Notifications.show(first, {
    ...notification,
    title: "Deployed: Second task",
  });
  const [entry] = Notifications.toastEntries(model);
  expect(model.entries).toHaveLength(1);
  expect(entry).toMatchObject({
    id: first.entries[0]?.id,
    title: "Deployed: Second task",
    actionLabel: "Reload app",
  });
  expect(toastTimeout(entry!)).toBe(0);
  expect(
    Notifications.update(
      model,
      Notifications.Message.Activated({
        generation: model.generation,
        id: entry!.id,
      }),
    ),
  ).toEqual({ model, outMessage: notification.action });
});

it("silently dismisses only the requested key and clears its action immediately", () => {
  const first = Notifications.show(Notifications.init(), error);
  const model = Notifications.show(first, undo);
  const dismissed = Notifications.dismiss(model, undo.key);
  expect(dismissed.entries).toEqual(first.entries);
  expect(
    Notifications.update(
      dismissed,
      Notifications.Message.Activated({
        generation: model.generation,
        id: model.entries[1]!.id,
      }),
    ),
  ).toEqual({ model: dismissed });
  expect(Notifications.dismiss(dismissed, undo.key)).toBe(dismissed);
});

it("admits a queued Undo after promotion and consumes it exactly once", () => {
  let model = Notifications.show(Notifications.init(), undo);
  const activate = Notifications.Message.Activated({
    generation: model.generation,
    id: model.entries[0]!.id,
  });
  for (let index = 0; index < defaultToastLimit; index++)
    model = Notifications.show(model, {
      ...error,
      key: `failure-${index}`,
    });
  expect(Notifications.update(model, activate)).toEqual({ model });

  const promoted = Notifications.dismiss(model, "failure-0");
  const activated = Notifications.update(promoted, activate);
  expect(activated.outMessage).toEqual(undo.action);
  expect(Notifications.update(activated.model, activate)).toEqual({
    model: activated.model,
  });
});
