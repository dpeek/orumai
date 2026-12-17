import { expect, it } from "@effect/vitest";
import { vi } from "vitest";
vi.mock("@orumai/ui", async () => {
  const Dialog = await import("../../../packages/ui/src/dialog-state.ts");
  const itemActionMenu =
    await import("../../../packages/ui/src/item-action-menu-state.ts");
  const dropdown =
    await import("../../../packages/ui/src/dropdown-menu-state.ts");
  const menu = {
    ...dropdown,
    create: () => ({ update: dropdown.createUpdate() }),
  };
  return {
    Dialog,
    DropdownMenu: menu,
    ItemActionMenu: {
      ...itemActionMenu,
      create: () => ({ update: itemActionMenu.createUpdate() }),
    },
  };
});
import { Dialog, ItemActionMenu } from "@orumai/ui";
import * as People from "./people.ts";
import * as Clients from "./connected-clients.ts";
import * as Notifications from "./notifications.ts";

const person = {
  id: "00000000-0000-4000-8000-000000000001",
  revision: "00000000-0000-4000-8000-000000000003",
  name: "Alex",
  self: false,
  photo: null,
  addresses: ["alex@example.com"],
  managedAddresses: [],
};
const other = {
  ...person,
  id: "00000000-0000-4000-8000-000000000002",
  name: "Sam",
};
const connection = {
  type: "CLI" as const,
  id: "device-one",
  name: "Work laptop",
  createdAt: 1,
};
const clients = () => ({
  ...Clients.initial,
  connections: [connection, { ...connection, type: "MCP" as const }],
});
const edit = () => {
  const opened = People.update(
    {
      ...People.initial,
      directory: {
        ...People.initial.directory,
        selected: person.id,
        records: [person, other],
      },
    },
    People.Message.EditedRecord(),
  );
  return People.update(opened.model, People.Message.SubmittedEdit());
};

it("edits or deletes the contact whose row menu was opened while another contact is selected", () => {
  const model = {
    ...People.initial,
    directory: {
      ...People.initial.directory,
      selected: other.id,
      records: [person, other],
    },
  };
  const menu = (message: ItemActionMenu.Message) =>
    People.Message.GotActionMenu({ message });
  const opened = People.update(
    model,
    menu(
      ItemActionMenu.Message.GotMenu({
        key: person.id,
        message: { _tag: "Opened" },
      }),
    ),
  ).model;
  const select = (item: "edit" | "delete") =>
    People.update(
      opened,
      menu(
        ItemActionMenu.Message.GotMenu({
          key: person.id,
          message: { _tag: "SelectedItem", item },
        }),
      ),
    );

  const editing = select("edit");
  expect(editing.outMessage).toEqual(
    People.OutMessage.OpenContact({ id: person.id }),
  );
  const visited = People.update(
    editing.model,
    People.Message.VisitedDirectory({ id: person.id, refresh: false }),
  );
  expect(visited.model.directory.edit).toEqual(person);

  const deleting = select("delete");
  expect(deleting.model.directory.deletion?.id).toBe(person.id);
  expect(deleting.model.directory.selected).toBe(other.id);
  expect(deleting.commands?.at(-1)?.args).toMatchObject({
    mutation: { _tag: "Delete", id: person.id, revision: person.revision },
  });
});
const revoke = () =>
  Clients.update(clients(), Clients.Message.RequestedRevocation(connection));
const applyOutcome = (
  out: People.OutMessage | Clients.OutMessage | undefined,
  model = Notifications.init(),
) => {
  if (out?._tag === "Notify")
    return Notifications.show(model, out.notification);
  if (out?._tag === "DismissNotification")
    return Notifications.dismiss(model, out.key);
  throw new Error("Expected notification outcome");
};

it("keeps contact validation/save failures beside the visible editor with no toast", () => {
  const pending = edit();
  const failed = People.update(
    pending.model,
    People.Message.Failed({
      request: pending.model.directory.editRequest!,
      error: "Enter a valid email address.",
    }),
  );
  expect(failed.model.directory.editError).toBe("Enter a valid email address.");
  expect(failed.model.directory.edit).toEqual(person);
  expect(failed.model.directory.editRequest).toBeNull();
  expect(applyOutcome(failed.outMessage).entries).toEqual([]);
});

it.each(["other-contact", "other-page"])(
  "reports a contact save failure only when its editor is hidden: %s",
  (destination) => {
    const pending = edit();
    const request = pending.model.directory.editRequest!;
    const navigated =
      destination === "other-contact"
        ? People.update(
            pending.model,
            People.Message.VisitedDirectory({ id: other.id, refresh: false }),
          ).model
        : pending.model;
    const failed = People.update(
      navigated,
      People.Message.Failed({ request, error: "Could not save." }),
      destination !== "other-page",
    );
    expect(failed.model.directory.editError).toBeNull();
    expect(failed.model.directory.editTarget).toBeNull();
    const toast = applyOutcome(failed.outMessage).entries[0]!;
    expect(toast.notification).toMatchObject({
      variant: "Error",
      description: "Alex",
    });
    expect(toast.notification.title).toContain("Reopen it in Contacts");
    expect(
      People.update(
        failed.model,
        People.Message.Failed({ request, error: "Late" }),
        false,
      ).outMessage,
    ).toBeUndefined();
  },
);

it("keeps profile dialog errors inline even outside Contacts and prevents closing during save", () => {
  const opened = {
    ...People.initial,
    dialog: { ...People.initial.dialog, isOpen: true },
    ready: true,
    person,
    saveRequest: "save",
  };
  expect(People.update(opened, People.Message.Closed()).model).toBe(opened);
  const requestClose = People.Message.GotDialogMessage({
    message: Dialog.Message.RequestedClose(),
  });
  expect(People.update(opened, requestClose).model).toBe(opened);
  const failed = People.update(
    opened,
    People.Message.Failed({
      request: "save",
      error: "Could not save the profile.",
    }),
    false,
  );
  expect(failed.model).toMatchObject({
    dialog: { isOpen: true },
    person,
    error: "Could not save the profile.",
    saveRequest: null,
  });
  expect(applyOutcome(failed.outMessage).entries).toEqual([]);
  const closed = People.update(failed.model, requestClose);
  expect(closed.model.dialog.isOpen).toBe(false);
  expect(closed.model.error).toBeNull();
});

it("silently clears an earlier hidden contact error after retry, rejects mismatched saves and ignores old sessions", () => {
  const pending = edit();
  const request = pending.model.directory.editRequest!;
  const failed = People.update(
    pending.model,
    People.Message.Failed({ request, error: "Could not save." }),
    false,
  );
  const queue = applyOutcome(failed.outMessage);
  const retry = People.update(failed.model, People.Message.SubmittedEdit());
  const savedMessage = People.Message.Saved({
    request: retry.model.directory.editRequest!,
    person: { ...person, name: "Alex updated" },
  });
  const saved = People.update(retry.model, savedMessage);
  expect(
    saved.model.directory.records?.find((item) => item.id === person.id)?.name,
  ).toBe("Alex updated");
  expect(applyOutcome(saved.outMessage).entries).toEqual([]);
  expect(applyOutcome(saved.outMessage, queue).entries).toEqual([]);
  expect(
    People.update(
      retry.model,
      People.Message.Saved({
        request: retry.model.directory.editRequest!,
        person: other,
      }),
    ).model,
  ).toBe(retry.model);
  expect(
    People.update(People.initial, savedMessage).outMessage,
  ).toBeUndefined();
  expect(People.update(saved.model, savedMessage).outMessage).toBeUndefined();
  const inline = People.update(
    retry.model,
    People.Message.Failed({
      request: retry.model.directory.editRequest!,
      error: "Invalid address.",
    }),
  );
  expect(applyOutcome(inline.outMessage, queue).entries).toEqual([]);
});

it("opens a confirmed directory without HTTP and reconciles type changes, tombstones and Undo by cursor", () => {
  const step = (
    model: typeof People.Model.Type,
    message: typeof People.Message.Type,
  ) => People.update(model, message, true, "owner");
  const confirmed = (
    version: number,
    ...people: readonly (typeof person | typeof company)[]
  ) =>
    People.Message.ReceivedDirectorySource({
      source: People.DirectorySource.Confirmed({ version, people }),
    });
  const company = {
    ...person,
    kind: "company" as const,
    name: "Alex Studio",
    addresses: [],
    domains: ["alex-studio.example.com"],
    revision: crypto.randomUUID(),
  };
  const opened = step(People.initial, confirmed(10, person));
  expect(opened.commands).toBeUndefined();
  const visited = step(
    opened.model,
    People.Message.VisitedDirectory({ id: person.id, refresh: true }),
  );
  expect(visited.commands).toBeUndefined();
  const editing = step(visited.model, People.Message.EditedRecord());
  const saving = step(editing.model, People.Message.SubmittedEdit());
  const saved = step(
    saving.model,
    People.Message.Saved({
      request: saving.model.directory.editRequest!,
      person: company,
      version: 12,
    }),
  );
  const replayed = step(saved.model, confirmed(11, person)).model;
  expect(People.directoryContacts(replayed.directory, "person")).toEqual([]);
  expect(People.directoryContacts(replayed.directory, "company")).toEqual([
    company,
  ]);

  const deletion = step(replayed, People.Message.RequestedDelete());
  const receipt = crypto.randomUUID();
  const deleted = step(
    deletion.model,
    People.Message.DeletedRecord({
      request: deletion.model.directory.deletion!.request,
      receipt,
      version: 13,
    }),
  );
  const preDelete = step(deleted.model, confirmed(12, company)).model;
  expect(preDelete.directory.records).toEqual([]);

  const restoring = step(
    preDelete,
    People.Message.RequestedRestore({
      id: company.id,
      name: company.name,
      receipt,
    }),
  );
  const restoredPerson = { ...company, revision: crypto.randomUUID() };
  const restored = step(
    restoring.model,
    People.Message.RestoredRecord({
      request: Object.keys(restoring.model.directory.restorations)[0]!,
      person: restoredPerson,
      version: 14,
    }),
  );
  expect(step(restored.model, confirmed(13)).model.directory.records).toEqual([
    restoredPerson,
  ]);
  const caughtUp = step(restored.model, confirmed(15)).model;
  expect(caughtUp.directory.records).toEqual([]);
  expect(caughtUp.directory.writes).toEqual({});
});

it("retries a cold fallback, keeps a newer HTTP snapshot, and fences denied or previous-session replies", () => {
  const step = (
    model: typeof People.Model.Type,
    message: typeof People.Message.Type,
  ) => People.update(model, message, true, "owner");
  const cold = step(
    People.initial,
    People.Message.ReceivedDirectorySource({
      source: People.DirectorySource.Fallback(),
    }),
  );
  expect(cold.commands?.[0]?.args).toMatchObject({ accountId: "owner" });
  const failed = step(
    cold.model,
    People.Message.DirectoryFailed({
      request: cold.model.directory.listRequest!,
    }),
  );
  expect(failed.model.directory.listFailed).toBe(true);
  const retried = step(failed.model, People.Message.RetriedDirectory());
  const legacy = { ...person, id: "00000000-0000-1000-8000-000000000001" };
  const response = People.Message.LoadedDirectory({
    request: retried.model.directory.listRequest!,
    people: [legacy],
    version: 12,
  });
  const loaded = step(retried.model, response);
  const older = step(
    loaded.model,
    People.Message.ReceivedDirectorySource({
      source: People.DirectorySource.Confirmed({ version: 11, people: [] }),
    }),
  );
  expect(older.model.directory.records).toEqual([legacy]);
  const denied = step(
    retried.model,
    People.Message.ReceivedDirectorySource({
      source: People.DirectorySource.Denied(),
    }),
  );
  expect(denied.model.directory.records).toBeNull();
  expect(
    step(denied.model, People.Message.RetriedDirectory()).commands,
  ).toBeUndefined();
  expect(step(denied.model, response).model).toBe(denied.model);
  expect(People.update(People.initial, response, true, "member").model).toBe(
    People.initial,
  );
});

it.each([true, false])(
  "keeps revocation failure inline only while Clients is visible: %s",
  (visible) => {
    const pending = revoke();
    const message = Clients.Message.Failed({
      request: pending.model.request!.id,
      error: "Could not revoke CLI access. Try again.",
    });
    const failed = Clients.update(pending.model, message, visible);
    expect(failed.model.connections).toEqual(clients().connections);
    expect(failed.model.error).toBe(visible ? message.error : "");
    expect(failed.model.request).toBeNull();
    const queue = applyOutcome(failed.outMessage);
    if (visible) expect(queue.entries).toEqual([]);
    else
      expect(queue.entries[0]?.notification).toMatchObject({
        variant: "Error",
        description: "Work laptop",
      });
    expect(
      Clients.update(failed.model, message, false).outMessage,
    ).toBeUndefined();
  },
);

it("silently clears revocation errors after success and only removes the matching client type/id", () => {
  const pending = revoke();
  const failed = Clients.update(
    pending.model,
    Clients.Message.Failed({
      request: pending.model.request!.id,
      error: "Could not revoke.",
    }),
    false,
  );
  const queue = applyOutcome(failed.outMessage);
  const retry = Clients.update(
    failed.model,
    Clients.Message.RequestedRevocation(connection),
  );
  const request = retry.model.request!.id;
  expect(
    Clients.update(
      retry.model,
      Clients.Message.Revoked({ ...connection, type: "MCP", request }),
    ).model,
  ).toBe(retry.model);
  const revoked = Clients.update(
    retry.model,
    Clients.Message.Revoked({ ...connection, request }),
  );
  expect(revoked.model.connections).toEqual([{ ...connection, type: "MCP" }]);
  expect(applyOutcome(revoked.outMessage).entries).toEqual([]);
  expect(applyOutcome(revoked.outMessage, queue).entries).toEqual([]);
  const inline = Clients.update(
    retry.model,
    Clients.Message.Failed({ request, error: "Still failed." }),
  );
  expect(applyOutcome(inline.outMessage, queue).entries).toEqual([]);
});

it("ignores stale client completions and session expiry after reset or a newer request", () => {
  const pending = revoke();
  const request = pending.model.request!.id;
  for (const state of [Clients.initial, revoke().model]) {
    for (const message of [
      Clients.Message.Revoked({ ...connection, request }),
      Clients.Message.Failed({ request, error: "Old" }),
      Clients.Message.SessionExpired({ request }),
      Clients.Message.Loaded({ request, connections: [], unavailable: [] }),
    ]) {
      expect(Clients.update(state, message)).toEqual({ model: state });
    }
  }
  expect(
    Clients.update(pending.model, Clients.Message.SessionExpired({ request }))
      .outMessage?._tag,
  ).toBe("SessionExpired");
  expect(
    Clients.update(
      pending.model,
      Clients.Message.RequestedRevocation(connection),
    ).model,
  ).toBe(pending.model);
  expect(
    Clients.update(
      clients(),
      Clients.Message.RequestedRevocation({ ...connection, id: "missing" }),
    ).commands,
  ).toBeUndefined();
});

it("keeps partial client loading failures contextual, preserving unavailable client types", () => {
  const codex = {
    type: "MCP" as const,
    id: "codex",
    name: "Codex",
    createdAt: 2,
  };
  const pending = Clients.update(clients(), Clients.Message.Requested());
  const loaded = Clients.update(
    pending.model,
    Clients.Message.Loaded({
      request: pending.model.request!.id,
      connections: [codex],
      unavailable: ["CLI"],
    }),
  );
  expect(loaded.model.connections).toEqual([codex, connection]);
  expect(loaded.model.unavailable).toEqual(["CLI"]);
  expect(loaded.outMessage).toBeUndefined();

  const retry = Clients.update(loaded.model, Clients.Message.Requested());
  expect(retry.model.connections).toBe(loaded.model.connections);
  expect(retry.model.unavailable).toBe(loaded.model.unavailable);
  expect(retry.commands).toHaveLength(1);
  expect(Clients.update(retry.model, Clients.Message.Requested()).model).toBe(
    retry.model,
  );
  const recovered = Clients.update(
    retry.model,
    Clients.Message.Loaded({
      request: retry.model.request!.id,
      connections: [codex],
      unavailable: [],
    }),
  );
  expect(recovered.model.connections).toEqual([codex]);
  expect(recovered.model.unavailable).toEqual([]);
  expect(
    Clients.update(
      Clients.initial,
      Clients.Message.Loaded({
        request: pending.model.request!.id,
        connections: [connection],
        unavailable: [],
      }),
    ).model,
  ).toBe(Clients.initial);
});

it("distinguishes a first load and a failed load from a confirmed empty list for invited accounts", () => {
  const started = Clients.update(
    { ...Clients.initial, allowBitwarden: false },
    Clients.Message.Requested(),
  );
  expect(started.model.connections).toBeNull();
  expect(started.commands?.[0]?.args).toMatchObject({ allowBitwarden: false });

  const failed = Clients.update(
    started.model,
    Clients.Message.Loaded({
      request: started.model.request!.id,
      connections: [],
      unavailable: ["CLI", "Extension", "MCP"],
    }),
  );
  expect(failed.model.connections).toEqual([]);
  expect(failed.model.unavailable).toEqual(["CLI", "Extension", "MCP"]);

  const retry = Clients.update(failed.model, Clients.Message.Requested());
  const recovered = Clients.update(
    retry.model,
    Clients.Message.Loaded({
      request: retry.model.request!.id,
      connections: [],
      unavailable: [],
    }),
  );
  expect(recovered.model).toMatchObject({
    connections: [],
    unavailable: [],
    request: null,
  });
});
