import { expect, it } from "@effect/vitest";
import { Story } from "effect/ui/testing";
import { vi } from "vitest";
import * as Name from "./settings-name.ts";
import {
  Events,
  Load,
  Message,
  Save,
  SaveName,
  WorkspaceSettings,
} from "./workspace-settings.ts";
import type { WorkspaceDetail } from "./workspaces-contract.ts";

vi.mock("@orumai/ui/effect", () => ({}));

const id = crypto.randomUUID();
const props = {
  accountId: "owner",
  workspaceId: id,
  revision: 0,
  canInviteAccounts: true,
  initialNames: {},
};
const detail: typeof WorkspaceDetail.Type = {
  id,
  name: "Original",
  revision: 0,
  role: "owner",
  membershipOpen: true,
  members: [],
  invitations: [],
};
const open = (data = detail) => {
  const screen = Story.start(WorkspaceSettings, props);
  return screen.resolve(
    Load,
    Message.Loaded({ request: screen.model.request!, data }),
  );
};
const editName = (message: Name.Message) =>
  Message.GotNameMessage({ workspaceId: id, message });

it("finishes a name save after leaving the route and invalidates the overview", () => {
  const screen = open();
  screen
    .send(editName(Name.Message.Edited({ value: "Updated" })))
    .emitted(Events.DraftsChanged({ names: screen.model.names }));
  screen
    .send(editName(Name.Message.Blurred()))
    .emitted(Events.DraftsChanged({ names: screen.model.names }));
  const request = screen.model.names[id]!.flight!.request;

  screen.keepPending(SaveName).props({ ...props, workspaceId: null });
  expect(screen.model.data).toBeNull();

  screen
    .resolve(
      SaveName,
      Name.Message.Finished({
        request,
        outcome: { _tag: "Saved", snapshot: { name: "Updated", revision: 1 } },
      }),
    )
    .emitted(Events.DraftsChanged({ names: {} }), Events.ListChanged());
  expect(screen.model.names).toEqual({});
});

it("reports a recoverable name draft before handing off an expired session", () => {
  const screen = open();
  screen
    .send(editName(Name.Message.Edited({ value: "Draft" })))
    .emitted(Events.DraftsChanged({ names: screen.model.names }));
  screen
    .send(editName(Name.Message.Blurred()))
    .emitted(Events.DraftsChanged({ names: screen.model.names }));

  screen
    .resolve(
      SaveName,
      Name.Message.Finished({
        request: screen.model.names[id]!.flight!.request,
        outcome: { _tag: "SignedOut" },
      }),
    )
    .emitted(
      Events.DraftsChanged({ names: screen.model.names }),
      Events.SessionExpired(),
    );
  expect(screen.model.names[id]).toMatchObject({
    value: "Draft",
    flight: null,
    recovery: { _tag: "Failed", attempted: "Draft" },
  });
});

it("requires content consent for the current recipient and rejects owner actions in the member view", () => {
  const screen = open();
  screen.send(Message.Changed({ value: "first@example.test" }));
  screen.send(Message.ConfirmedContentSharing({ confirmed: true }));
  screen.send(Message.Changed({ value: "second@example.test" }));
  screen.send(Message.Submitted()).expectNone();
  screen.send(Message.SubmittedAdd()).expectNone();

  screen.send(Message.ConfirmedContentSharing({ confirmed: true }));
  screen.send(Message.Submitted());
  screen
    .resolve(
      Save,
      Message.Saved({
        request: screen.model.request!,
        action: {
          _tag: "Invite",
          workspaceId: id,
          email: "second@example.test",
        },
      }),
    )
    .emitted(Events.ListChanged());
  screen.resolve(
    Load,
    Message.Loaded({
      request: screen.model.request!,
      data: { ...detail, role: "member" },
    }),
  );

  screen.send(editName(Name.Message.Edited({ value: "Denied" }))).expectNone();
  screen.send(Message.Changed({ value: "third@example.test" }));
  screen.send(Message.ConfirmedContentSharing({ confirmed: true }));
  screen.send(Message.Submitted()).expectNone();
  screen.send(Message.SubmittedAdd()).expectNone();
  screen.send(Message.RequestedTransfer({ accountId: "owner" })).expectNone();
  expect(screen.model.names).toEqual({});
  expect(screen.model.confirmation).toBeNull();
});
