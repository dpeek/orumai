import { afterEach, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import {
  itemsFallbackHeader,
  itemsVersionHeader,
} from "./item-sync-contract.ts";
import { refreshItems } from "./item-replica.ts";
import { vi } from "vitest";
import { chatConversationPath } from "./chat-contract.ts";
import { projectDescriptionLimit } from "./task-projects-contract.ts";
import {
  initial,
  projectLinks,
  projectSource,
  Message,
  update,
  type Field,
  type Model,
} from "./task-projects.ts";

vi.mock("./item-replica.ts", () => ({ refreshItems: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());

vi.mock("@orumai/ui", async () => {
  const Dialog = await import("../../../packages/ui/src/dialog-state.ts");
  const menu =
    await import("../../../packages/ui/src/item-action-menu-state.ts");
  return {
    Dialog,
    ItemActionMenu: {
      ...menu,
      create: () => ({ update: menu.createUpdate() }),
    },
  };
});

const project = {
  id: crypto.randomUUID(),
  name: "Release",
  description: "First line\n\n<plain text>",
  repositoryUrl: "https://example.test/release.git",
  baseBranch: "main",
};
const ready = { ...initial, projects: [project] };
const sync = (model: Model, version: number, name: string) =>
  update(
    model,
    Message.Synced({ version, projects: [{ ...project, name }] }),
    "owner",
  ).model;

it("waits for the shared list, using the fallback for old, unavailable or incomplete feeds", () => {
  const index = {
    version: 4,
    projectsComplete: true,
    items: [],
    relations: [],
  };
  expect(projectSource(null, false, null)).toBeNull();
  expect(projectSource(index, false, null)).toEqual(
    Message.Synced({ version: 4, projects: [] }),
  );
  expect(projectSource(index, true, null)?._tag).toBe("Load");
  expect(
    projectSource({ ...index, projectsComplete: false }, false, null)?._tag,
  ).toBe("Load");
  expect(
    projectSource({ version: 4, items: [], relations: [] }, false, null)?._tag,
  ).toBe("Load");
  expect(projectSource(index, false, project.id)?._tag).toBe("Load");
});

it("rejects a late fallback after recovery and preserves a project edit draft across updates", () => {
  const loading = update(
    initial,
    Message.Load({ refresh: true }),
    "owner",
  ).model;
  const confirmed = sync(loading, 3, "Current");
  const late = update(
    confirmed,
    Message.Loaded({ request: loading.load!, projects: [], itemVersion: 2 }),
    "owner",
  );
  expect(late.model.projects).toEqual(confirmed.projects);
  const opened = update(
    confirmed,
    Message.OpenedEdit({ id: project.id }),
    "owner",
  ).model;
  const draft = change(opened, "description", "Unsaved");
  const newer = sync(draft, 5, "New name");
  expect(newer.form?.fields.description).toBe("Unsaved");
  expect(newer.projects?.[0]?.name).toBe("New name");
  expect(sync(newer, 4, "Old name").projects).toEqual(newer.projects);
});

it("keeps a fallback ahead of a stale shared cursor until the feed catches up", async () => {
  const loading = update(initial, Message.Load({ refresh: true }), "owner");
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json([project], { headers: { [itemsVersionHeader]: "6" } }),
      ),
  );
  const loaded = update(
    loading.model,
    await Effect.runPromise(loading.commands![0]!.effect),
    "owner",
  ).model;
  expect(sync(loaded, 5, "Stale").projects).toEqual([project]);
  expect(sync(loaded, 7, "Changed").projects?.[0]?.name).toBe("Changed");
});

it("keeps a confirmed edit until its cursor arrives and ignores a save response behind a newer snapshot", async () => {
  const opened = update(
    ready,
    Message.OpenedEdit({ id: project.id }),
    "owner",
  ).model;
  const saving = update(
    change(opened, "name", "Local"),
    Message.Submitted(),
    "owner",
  );
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(
        Response.json(
          { ...project, name: "Local" },
          { headers: { [itemsVersionHeader]: "8" } },
        ),
      ),
  );
  const receipt = await Effect.runPromise(saving.commands![0]!.effect);
  expect(refreshItems).toHaveBeenCalledWith("owner", undefined);
  const saved = update(saving.model, receipt, "owner").model;
  expect(sync(saved, 7, "Stale").projects?.[0]?.name).toBe("Local");
  expect(sync(saved, 9, "Latest").projects?.[0]?.name).toBe("Latest");
  const ahead = sync(saving.model, 9, "Latest");
  expect(update(ahead, receipt, "owner").model.projects?.[0]?.name).toBe(
    "Latest",
  );
});

it("rechecks writes from an older Worker without undoing a newer edit or replaying the pre-save list", async () => {
  const opened = update(
    sync(initial, 6, "Before"),
    Message.OpenedEdit({ id: project.id }),
    "owner",
  ).model;
  const saving = update(
    change(opened, "name", "Local"),
    Message.Submitted(),
    "owner",
  );
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ ...project, name: "Local" }))
    .mockResolvedValueOnce(
      Response.json([{ ...project, name: "Server" }], {
        headers: { [itemsVersionHeader]: "9" },
      }),
    );
  vi.stubGlobal("fetch", fetch);
  const receipt = await Effect.runPromise(saving.commands![0]!.effect);
  const newer = sync(saving.model, 8, "Newer");
  const delayed = update(newer, receipt, "owner");
  expect(delayed.model.projects?.[0]?.name).toBe("Newer");
  const reload = delayed.commands?.find(
    ({ name }) => name === "LoadTaskProjects",
  );
  const checked = update(
    delayed.model,
    await Effect.runPromise(reload!.effect),
    "owner",
  );
  expect(fetch.mock.lastCall?.[1].headers[itemsFallbackHeader]).toBe("1");
  expect(checked.model.projects?.[0]?.name).toBe("Server");
  expect(checked.model.itemVersion).toBe(9);

  const saved = update(saving.model, receipt, "owner").model;
  expect(saved.projects?.[0]?.name).toBe("Local");
  expect(sync(saved, 6, "Before").projects?.[0]?.name).toBe("Local");
  const legacy = update(
    saved,
    Message.Loaded({
      request: saved.load!,
      projects: [{ ...project, name: "Local" }],
      itemVersion: null,
    }),
    "owner",
  ).model;
  expect(sync(legacy, 6, "Before").projects?.[0]?.name).toBe("Local");
  expect(sync(legacy, 7, "Local").itemVersion).toBe(7);
});

it("links eligible project chats for owners and only makes web repositories clickable", () => {
  const github = {
    ...project,
    repositoryUrl: "git@github.com:fixture/launch.git",
  };
  expect(projectLinks(github, "owner")).toEqual({
    repository: null,
    chat: chatConversationPath(github.id),
  });
  expect(projectLinks(github, "pilot")).toEqual({
    repository: null,
    chat: null,
  });
  expect(projectLinks(project, "owner")).toEqual({
    repository: project.repositoryUrl,
    chat: null,
  });
});

const change = (model: Model, field: Field, value: string) =>
  update(model, Message.ChangedField({ field, value }), "owner").model;

it("creates a project with a multiline description and checks its length before saving", () => {
  const opened = update(ready, Message.OpenedCreate(), "owner").model;
  expect(opened.form?.fields.description).toBe("");
  const named = change(opened, "name", project.name);
  const configured = change(named, "repositoryUrl", project.repositoryUrl);
  const invalid = change(
    configured,
    "description",
    "x".repeat(projectDescriptionLimit + 1),
  );
  const rejected = update(invalid, Message.Submitted(), "owner");
  expect(rejected.commands).toBeUndefined();
  expect(rejected.model.form?.errors.description).toBeTruthy();
  const corrected = change(rejected.model, "description", project.description);
  const save = update(corrected, Message.Submitted(), "owner");
  expect(save.commands?.[0]?.args).toMatchObject({
    accountId: "owner",
    editing: false,
    project: { ...project, id: opened.form!.id },
  });
});

it("edits the selected project in the existing dialog and can clear its description", () => {
  const edit = (id: string) => Message.OpenedEdit({ id });
  expect(update(ready, edit(crypto.randomUUID()), "owner").model).toBe(ready);
  const opened = update(ready, edit(project.id), "owner").model;
  expect(opened.form?.fields.description).toBe(project.description);
  const cleared = change(opened, "description", "");
  expect(update(cleared, edit(project.id), "owner").model).toBe(cleared);
  const save = update(cleared, Message.Submitted(), "owner");
  expect(save.commands?.[0]?.args).toMatchObject({
    editing: true,
    project: { ...project, description: "" },
  });
});
