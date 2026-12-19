import { expect, it } from "@effect/vitest";
import { Story } from "effect/ui/testing";
import { vi } from "vitest";
import {
  Events,
  Load,
  Message,
  WorkspaceOverview,
} from "./workspace-overview.ts";

vi.mock("@orumai/ui/effect", () => ({}));

const props = { accountId: "owner", visible: false, revision: 0 };
const empty = { initialWorkspace: null, workspaces: [], invitations: [] };

it("publishes the invitation count from the fresh list after an overlapping change", () => {
  const screen = Story.start(WorkspaceOverview, props);
  const invitation = { id: crypto.randomUUID(), name: "Shared workspace" };
  screen
    .keepPending(Load)
    .props({ ...props, revision: 1 })
    .resolve(Load, Message.Loaded({ data: empty }));
  expect(screen.model.data).toBeNull();
  expect(screen.model.busy).toBe(true);

  screen
    .resolve(
      Load,
      Message.Loaded({ data: { ...empty, invitations: [invitation] } }),
    )
    .emitted(Events.InvitationCountChanged({ count: 1 }));
  expect(screen.model.busy).toBe(false);
});

it("recovers the overview after a failed list request", () => {
  const screen = Story.start(WorkspaceOverview, { ...props, visible: true });
  screen
    .resolve(Load, Message.LoadFailed({ error: "Try again." }))
    .emitted(Events.InvitationCountChanged({ count: 0 }));
  expect(screen.model.loadError).toBe("Try again.");
  expect(screen.model.busy).toBe(false);

  screen.send(Message.Retried());
  expect(screen.model.loadError).toBeNull();
  expect(screen.model.busy).toBe(true);
  screen
    .resolve(Load, Message.Loaded({ data: empty }))
    .emitted(Events.InvitationCountChanged({ count: 0 }));
  expect(screen.model.data).toEqual(empty);
});
