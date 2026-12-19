import { CommandMenu } from "@orumai/ui/effect";
import { Scene as EffectScene } from "effect/ui/testing";
import { Locator } from "effect/ui/testing";
import { HtmlLocator } from "effect/ui/html/testing";
import { Effect } from "effect";
import { expect, it } from "@effect/vitest";
import { Dialog } from "@orumai/ui";
import type { Html } from "effect/ui/html";
import { routeScene } from "./route-view-test-support.ts";
import { vi } from "vitest";
import { control } from "./relation-filter-view.ts";
import type { IndexedItem, ItemIndex } from "./item-sync-contract.ts";
import { searchLimit } from "./search-contract.ts";
import {
  choices,
  clearPrivateSelection,
  initial,
  initialPrivate,
  Message,
  type Model,
  PrivateMessage,
  refreshPrivate,
  requestChoices,
  updatePrivate,
  selectedTitle,
  toDialog,
  update,
  withPicker,
  workspaceChoices,
} from "./relation-filter.ts";

vi.mock(
  import.meta.resolve("@stylexjs/stylex", import.meta.resolve("@orumai/ui")),
  () => ({
    create: (styles: unknown) => styles,
    defineVars: (tokens: unknown) => tokens,
    createTheme: () => ({}),
    defineMarker: () => ({}),
    defaultMarker: () => ({}),
    keyframes: () => "pulse",
    props: () => ({ className: "test" }),
    when: { ancestor: (selector: string) => selector },
  }),
);

const item = (
  kind: IndexedItem["kind"],
  title: string,
  updatedAt: number,
): IndexedItem => ({
  id: crypto.randomUUID(),
  kind,
  title,
  updatedAt,
  tagIds: [],
});
const task = item("task", "Send launch brief", 2);
const file = item("file", "Launch brief.pdf", 1);
const view = item("view", "Launch plans", 3);
const project = item("project", "Launch", 1);
const index: ItemIndex = {
  version: 1,
  items: [task, file, view],
  relations: [],
};
const opened = () => update(initial, Message.Open()).model;
const input = () => Message.ChangedQuery({ query: "BRIEF  launch" });
const pick = (item: IndexedItem) => Message.Picked({ id: item.id });

it("offers recent tasks, files and views and filters by title from the current local index", () => {
  expect(choices(null, "")).toEqual([]);
  expect(choices(index, "").map((row) => row.kind)).toEqual([
    "view",
    "task",
    "file",
  ]);
  const typed = update(opened(), input());
  expect(choices(index, typed.model.query).map((row) => row.id)).toEqual([
    task.id,
    file.id,
  ]);
  expect(choices({ ...index, items: [view] }, typed.model.query)).toEqual([]);
});

it("groups matching targets across workspaces and sends the selected item's exact source", () => {
  const personal = {
    id: crypto.randomUUID(),
    name: "My workspace",
    initial: true,
    index,
  };
  const shared = {
    id: crypto.randomUUID(),
    name: "Team",
    initial: false,
    index: { ...index, items: [{ ...task, title: "Send team launch" }] },
  };
  const sources = [personal, shared];
  const { groups, items } = workspaceChoices(sources, "send");
  expect(groups).toEqual([
    { id: personal.id, label: personal.name },
    { id: shared.id, label: shared.name },
  ]);
  expect(items).toMatchObject([
    { id: task.id, value: task.id, group: personal.id },
    {
      id: task.id,
      value: `${shared.id}/${task.id}`,
      workspaceId: shared.id,
      group: shared.id,
    },
  ]);
  const filtered = workspaceChoices(sources, "team");
  expect(filtered.groups).toEqual([]);
  expect(filtered.items[0]).not.toHaveProperty("group");
  const selection = {
    id: task.id,
    workspaceId: shared.id,
  } as const;
  const model = opened();
  expect(update(model, Message.Picked(selection)).outMessage).toEqual({
    _tag: "Selected",
    ...selection,
  });
});

const access = {
  workspaceId: crypto.randomUUID(),
  initial: true,
  accessRevision: "a".repeat(32),
};
const mail = {
  id: task.id,
  kind: "mail-conversation",
  title: "Launch brief",
  href: "/app/mail",
  reference: {
    source: "mail",
    mailboxId: "personal",
    conversationItemId: task.id,
  },
  canUnlink: false,
} as const;
const workspace = {
  id: access.workspaceId,
  name: "Personal",
  initial: true,
  index: {
    ...index,
    items: [
      ...index.items,
      project,
      item("tag", "Release", 1),
      item("contact", "Sam", 1),
      item("link", "Docs", 1),
    ],
  },
};
const privateUpdate = (model: typeof initialPrivate, message: PrivateMessage) =>
  updatePrivate(model, message, "owner", "mail").model;

it.effect(
  "opens one Related to menu with workspace and Mail results and no relationship selector",
  () =>
    Effect.gen(function* () {
      const picker = {
        update,
        view: (model: Model, h: Html.H<Message>) =>
          control(
            {
              model,
              index,
              workspaces: [workspace],
              failed: false,
              selected: null,
              privateFilter: {
                target: "mail",
                model: {
                  ...initialPrivate,
                  picker: model,
                  access,
                  choices: [mail],
                },
                onPick: () => Message.Focused(),
              },
              toParentMessage: (message) => message,
            },
            h,
          ),
      };
      {
        const scene = yield* routeScene(picker, initial);
        scene.click(HtmlLocator.role("button", { name: "Related to" }));
        scene.expect(Locator.tag("select")).toBeAbsent();
        const menus = EffectScene.children(scene.view, CommandMenu);
        expect(menus).toHaveLength(1);
        expect(menus[0]?.props).toMatchObject({
          config: {
            listLabel: "Related to",
            items: expect.arrayContaining([
              expect.objectContaining({ label: task.title, detail: "Task" }),
              expect.objectContaining({
                label: mail.title,
                detail: "Conversation",
              }),
            ]),
          },
        });
      }
    }),
);

it("offers every workspace kind and Mail together without confusing identical IDs", () => {
  const picker = {
    ...initialPrivate,
    access,
    picker: opened(),
    choices: [mail],
  };
  const { items, groups } = workspaceChoices([workspace], "", picker);
  expect(groups.map(({ label }) => label)).toEqual(["Personal", "Mail"]);
  expect(items.map(({ kind }) => kind).sort()).toEqual([
    "contact",
    "file",
    "link",
    "mail-conversation",
    "project",
    "tag",
    "task",
    "view",
  ]);
  expect(
    items.filter(({ id }) => id === task.id).map(({ value }) => value),
  ).toEqual([task.id, `mail/${task.id}`]);
  const selected = privateUpdate(
    picker,
    PrivateMessage.Picked({ id: mail.id }),
  );
  expect(selected.picker.dialog.isOpen).toBe(false);
  expect(selected.selection?.reference).toEqual(mail.reference);
  const cleared = clearPrivateSelection(selected);
  expect(cleared.selection).toBeNull();
  expect(
    privateUpdate(
      cleared,
      PrivateMessage.LoadedMembers({
        request: selected.memberRequest!,
        members: [task.id],
      }),
    ),
  ).toBe(cleared);
});

it("offers only authorized workspace targets when filtering Mail conversations", () => {
  const taskChoice = {
    id: task.id,
    title: task.title,
    kind: "task" as const,
    href: "/app/tasks",
    canUnlink: false,
    reference: {
      source: "workspace" as const,
      workspaceId: access.workspaceId,
      id: task.id,
    },
  };
  const picker = {
    ...initialPrivate,
    access,
    picker: opened(),
    choices: [taskChoice],
  };
  const targets = workspaceChoices([workspace], "", picker, "workspace");
  expect(targets.items).toEqual([
    expect.objectContaining({ id: task.id, private: true, kind: "task" }),
  ]);
  expect(
    workspaceChoices([workspace], "", { ...picker, access: null }, "workspace")
      .items,
  ).toEqual([]);
  expect(
    workspaceChoices(
      [workspace],
      "",
      { ...picker, choices: [mail] },
      "workspace",
    ).items,
  ).toEqual([]);
  const result = updatePrivate(
    picker,
    PrivateMessage.Picked({ id: task.id }),
    "owner",
    "workspace",
  );
  expect(result.model.selection?.reference).toEqual(taskChoice.reference);
});

it("keeps local results available and drops stale Mail choices on new queries, close or lost access", () => {
  const first = requestChoices(
    { ...initialPrivate, access, picker: opened() },
    "owner",
    "mail",
  ).model;
  const late = PrivateMessage.LoadedChoices({
    request: first.choiceRequest!,
    items: [mail],
  });
  const typed = update(first.picker, input()).model;
  const next = requestChoices(withPicker(first, typed), "owner", "mail").model;
  const closed = withPicker(
    first,
    update(first.picker, toDialog(Dialog.Message.RequestedClose())).model,
  );
  const revoked = refreshPrivate(first, "owner", null, "mail").model;
  for (const current of [next, closed, revoked]) {
    expect(privateUpdate(current, late)).toBe(current);
    expect(
      workspaceChoices([workspace], typed.query, current).items.map(
        ({ id }) => id,
      ),
    ).toEqual([task.id, file.id]);
    expect(
      privateUpdate(current, PrivateMessage.Picked({ id: mail.id })).selection,
    ).toBeNull();
  }
});

it("limits workspace results without crowding out conversations", () => {
  const crowded = {
    ...workspace,
    index: {
      ...index,
      items: Array.from({ length: searchLimit + 5 }, (_, i) =>
        item("file", `Launch ${i}`, i + 5),
      ),
    },
  };
  const rows = workspaceChoices([crowded], "launch", {
    ...initialPrivate,
    access,
    choices: [mail],
  }).items;
  expect(rows).toHaveLength(searchLimit + 1);
  expect(rows.at(-1)?.kind).toBe("mail-conversation");
});

it("returns the ID, closes the dialog and starts fresh when choosing a different source", () => {
  const typed = update(opened(), input()).model;
  const selected = update(typed, pick(task));
  expect(selected.outMessage).toEqual({ _tag: "Selected", id: task.id });
  expect(selected.model.dialog.isOpen).toBe(false);
  expect(update(selected.model, pick(file)).outMessage).toBeUndefined();
  const reopened = update(selected.model, Message.Open()).model;
  expect(reopened.query).toBe("");
  expect(update(reopened, pick(view)).outMessage).toEqual({
    _tag: "Selected",
    id: view.id,
  });
});

it("cancels without changing the filter and restores trigger focus when clearing", () => {
  const canceled = update(opened(), toDialog(Dialog.Message.RequestedClose()));
  expect(canceled.model.dialog.isOpen).toBe(false);
  expect(canceled.outMessage).toBeUndefined();
  const cleared = update(canceled.model, Message.Clear());
  expect(cleared.outMessage).toEqual({ _tag: "Selected", id: null });
  expect(cleared.commands).toHaveLength(1);
});

it("uses the latest title without falling back to the old one after removal", () => {
  expect(selectedTitle(null, false, file.id)).toBe("Loading…");
  expect(selectedTitle(null, true, file.id)).toBe("Unavailable item");
  expect(selectedTitle(index, false, file.id)).toBe(file.title);
  const renamed = { ...index, items: [{ ...file, title: "New name" }] };
  expect(selectedTitle(renamed, false, file.id)).toBe("New name");
  expect(selectedTitle({ ...index, items: [] }, false, file.id)).toBe(
    "Unavailable item",
  );
});
