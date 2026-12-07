import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import { Schema } from "effect";
import { redeemInvitationPath } from "../account-invitation-contract.ts";
import { Project, taskProjectsApi } from "../task-projects-contract.ts";
import { Task, taskApi, tasksApi } from "../tasks-contract.ts";
import {
  invitePilot,
  password,
  pilotEmail,
  pilotPassword,
  screenPilotPasswords,
  setupWorker,
} from "./worker-test-fixture.ts";

it("validates projects and persists task associations within the current account", async () => {
  using sqlite = new Database(":memory:");
  const fixture = await setupWorker(sqlite);
  const { call, cookies, origin, request, signIn } = fixture;
  const session = cookies(await signIn(password));
  const send = (
    path: string,
    method: "PUT" | "GET",
    cookie: string,
    body?: unknown,
  ) =>
    request(path, {
      method,
      headers: {
        cookie,
        origin,
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const project = {
    id: crypto.randomUUID(),
    name: "Workspace repository",
    repositoryUrl: "https://example.net/workspace/repo.git",
    baseBranch: "main",
  };
  expect((await call(taskProjectsApi)).status).toBe(401);
  for (const invalid of [
    { name: " " },
    { repositoryUrl: "/local/repo" },
    { repositoryUrl: "https://user:secret@example.net/workspace/repo.git" },
    { baseBranch: "release..current" },
  ]) {
    expect(
      (await call(taskProjectsApi, { ...project, ...invalid }, session)).status,
    ).toBe(400);
  }
  const created = await call(taskProjectsApi, project, session);
  expect(created.status).toBe(201);
  expect(await created.json()).toEqual(project);
  const edited = {
    ...project,
    name: "Application",
    repositoryUrl: "git@example.net:workspace/application.git",
    baseBranch: "release/current",
  };
  expect(
    await (await send(taskProjectsApi, "PUT", session, edited)).json(),
  ).toEqual(edited);
  expect(await (await send(taskProjectsApi, "GET", session)).json()).toEqual([
    edited,
  ]);

  const invitation = await invitePilot({ ...fixture, session });
  screenPilotPasswords();
  try {
    const redeemed = await call(redeemInvitationPath, {
      secret: invitation.secret,
      newPassword: pilotPassword,
    });
    expect(redeemed.ok).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
  const pilot = cookies(await signIn(pilotPassword, pilotEmail));
  expect(await (await send(taskProjectsApi, "GET", pilot)).json()).toEqual([]);
  expect((await send(taskProjectsApi, "PUT", pilot, edited)).status).toBe(404);

  const draft = { id: crypto.randomUUID(), title: "Project task" };
  expect(
    (await call(tasksApi, { ...draft, projectId: project.id }, pilot)).status,
  ).toBe(409);
  const existing = Schema.decodeUnknownSync(Task)(
    await (await call(tasksApi, draft, session)).json(),
  );
  expect(existing.projectId).toBeNull();
  const update = (input: unknown, cookie = session, id = existing.id) =>
    send(taskApi(id), "PUT", cookie, input);
  const assigned = Schema.decodeUnknownSync(Task)(
    await (await update({ ...existing, projectId: project.id })).json(),
  );
  expect(assigned.projectId).toBe(project.id);
  const { projectId, ...legacyUpdate } = assigned;
  const stillAssigned = Schema.decodeUnknownSync(Task)(
    await (await update({ ...legacyUpdate, status: "in-review" })).json(),
  );
  expect(stillAssigned.projectId).toBe(projectId);
  expect(
    await (await update({ ...stillAssigned, projectId: null })).json(),
  ).toMatchObject({ projectId: null });

  const pilotTask = Schema.decodeUnknownSync(Task)(
    await (await call(tasksApi, draft, pilot)).json(),
  );
  expect(
    (await update({ ...pilotTask, projectId: project.id }, pilot, pilotTask.id))
      .status,
  ).toBe(400);
  expect(await (await send(tasksApi, "GET", pilot)).json()).toMatchObject({
    tasks: [{ id: pilotTask.id, projectId: null }],
  });
});
