import { expect, it } from "@effect/vitest";
import { Story } from "effect/ui/testing";
import { vi } from "vitest";
import {
  ConnectedClients,
  Load,
  Message,
  Outcome,
  Revoke,
} from "./connected-clients.ts";

vi.mock("@orumai/ui/effect", () => ({}));

const cli = {
  type: "CLI" as const,
  id: "device-one",
  name: "Work laptop",
  createdAt: 1,
};
const mcp = { ...cli, type: "MCP" as const, name: "Codex", createdAt: 2 };
const props = { visible: true, allowBitwarden: true, disabled: false };
const busy = (value: boolean) => Outcome.Busy({ busy: value });
const key = "client-revoke:CLI:device-one";
const dismiss = Outcome.DismissNotification({ key });

it("keeps previously loaded rows for unavailable clients until a retry recovers", () => {
  const story = Story.start(ConnectedClients, props)
    .send(Message.Requested())
    .emitted(busy(true))
    .expectExact(Load.make({ allowBitwarden: true }));
  expect(story.model.connections).toBeNull();

  story
    .resolve(Load, Message.Loaded({ connections: [cli, mcp], unavailable: [] }))
    .emitted(busy(false))
    .send(Message.Requested())
    .emitted(busy(true))
    .resolve(Load, Message.Loaded({ connections: [mcp], unavailable: ["CLI"] }))
    .emitted(busy(false));
  expect(story.model.connections).toEqual([mcp, cli]);
  expect(story.model.unavailable).toEqual(["CLI"]);

  story
    .send(Message.Requested())
    .emitted(busy(true))
    .expectExact(Load.make({ allowBitwarden: true }))
    .keepPending(Load)
    .send(Message.Requested())
    .expectExact(Load.make({ allowBitwarden: true }));
  expect(story.model.connections).toEqual([mcp, cli]);

  story
    .resolve(Load, Message.Loaded({ connections: [mcp], unavailable: [] }))
    .emitted(busy(false), {
      _tag: "RecoverFocus",
      from: "connected-clients-retry",
      to: "client-revoke-MCP-device-one",
    });
  expect(story.model.connections).toEqual([mcp]);
  expect(story.model.unavailable).toEqual([]);
});

it("excludes Bitwarden for invited accounts and distinguishes a failed load from an empty list", () => {
  const story = Story.start(ConnectedClients, {
    ...props,
    allowBitwarden: false,
  })
    .send(Message.Requested())
    .emitted(busy(true))
    .expectExact(Load.make({ allowBitwarden: false }))
    .resolve(
      Load,
      Message.Loaded({
        connections: [],
        unavailable: ["CLI", "Extension", "MCP"],
      }),
    )
    .emitted(busy(false));
  expect(story.model.unavailable).toEqual(["CLI", "Extension", "MCP"]);

  story
    .send(Message.Requested())
    .emitted(busy(true))
    .resolve(Load, Message.Loaded({ connections: [], unavailable: [] }))
    .emitted(busy(false), {
      _tag: "RecoverFocus",
      from: "connected-clients-retry",
      to: "connected-clients-content",
    });
  expect(story.model.connections).toEqual([]);
  expect(story.model.unavailable).toEqual([]);
});

const loaded = () =>
  Story.start(ConnectedClients, props)
    .send(Message.Requested())
    .emitted(busy(true))
    .resolve(Load, Message.Loaded({ connections: [cli, mcp], unavailable: [] }))
    .emitted(busy(false));
const pending = () =>
  loaded()
    .send(Message.RequestedRevocation({ ...cli, id: "missing" }))
    .expectNone()
    .send(Message.RequestedRevocation(cli))
    .emitted(busy(true))
    .expectExact(Revoke.make({ type: cli.type, id: cli.id }));

it.each([true, false])(
  "reports revoke failures in one place when visible is %s",
  (visible) => {
    const error = "Could not revoke CLI access. Try again.";
    const story = pending()
      .keepPending(Revoke)
      .props({ ...props, visible })
      .resolve(Revoke, Message.RevokeFailed())
      .emitted(
        busy(false),
        visible
          ? dismiss
          : Outcome.Notify({
              notification: {
                key,
                variant: "Error",
                title: error,
                description: cli.name,
              },
            }),
      );
    expect(story.model.error).toBe(visible ? error : null);
    expect(story.model.connections).toEqual([mcp, cli]);
    expect(story.model.request).toBeNull();
  },
);

it.each([true, false])(
  "revokes only the matching type and ID when visible is %s",
  (visible) => {
    const story = pending()
      .keepPending(Revoke)
      .props({ ...props, visible })
      .send(Message.RequestedRevocation(mcp))
      .expectExact(Revoke.make({ type: cli.type, id: cli.id }))
      .resolve(Revoke, Message.Revoked())
      .emitted(busy(false), dismiss);
    if (visible)
      story.emitted({
        _tag: "RecoverFocus",
        from: "client-revoke-CLI-device-one",
        to: "client-revoke-MCP-device-one",
      });
    expect(story.current.emitted).toHaveLength(0);
    expect(story.model.connections).toEqual([mcp]);
  },
);

it("relays session expiry from the revoke request", () => {
  pending()
    .resolve(Revoke, Message.SessionExpired())
    .emitted(Outcome.SessionExpired());
});
