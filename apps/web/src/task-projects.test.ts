import { expect, it } from "@effect/vitest";
import { vi } from "vitest";
import { chatConversationPath } from "./chat-contract.ts";
import { projectDescriptionLimit } from "./task-projects-contract.ts";
import {
  initial,
  projectLinks,
  Message,
  update,
  type Field,
  type Model,
} from "./task-projects.ts";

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
