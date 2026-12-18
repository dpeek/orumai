import { expect, it, vi } from "@effect/vitest";
import { taskRunnerScopes } from "@orumai/core/cli-auth";
import { Database } from "bun:sqlite";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import { fileNameHeader } from "../files-contract.ts";
import { imageUploadLimit } from "../image-upload.ts";
import {
  chatAuthorPhotoApi,
  chatChannelChanged,
  chatChannelsApi,
  chatMembersApi,
  chatMessagesApi,
} from "../chat-contract.ts";
import {
  invitationsPath,
  redeemInvitationPath,
} from "../account-invitation-contract.ts";
import {
  projectChatActionApi,
  projectChatClaimApi,
  projectChatEventsApi,
  projectChatImageApi,
  projectChatQueued,
  projectChatRunnerImageApi,
  projectChatRunnerUploadApi,
  projectChatStageImageApi,
} from "../project-chat-contract.ts";
import {
  taskRunnerEventsPath,
  workspaceEventsPath,
  type WorkspaceChange,
} from "../workspace-change-contract.ts";
import { publishWorkspaceChange, socketSession } from "./workspace-events.ts";
import { collectFileObjects } from "./files-store.ts";
import {
  email as ownerEmail,
  password,
  setupWorker,
} from "./worker-test-fixture.ts";

it("keeps project messages private and fences concurrent, expired, and repeated runner updates", async () => {
  using db = new Database(":memory:");
  const photoKey = crypto.randomUUID();
  const photoBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const pngBytes = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  const objects = new Map<string, ArrayBuffer>();
  let loseUploadResponse = true;
  const makeSocket = (headers: Headers) => ({
    readyState: WebSocket.OPEN as number,
    deserializeAttachment: () => socketSession(headers),
    send: vi.fn(),
    close: vi.fn(),
  });
  const sockets: ReturnType<typeof makeSocket>[] = [];
  const {
    env,
    origin,
    call,
    request,
    signIn,
    cookies,
    messages,
    awaitDeliveries,
  } = await setupWorker(db, {
    FILE_UPLOADS: {
      put: async (key: string, bytes: ArrayBuffer) => {
        if (objects.has(key)) return null;
        objects.set(key, bytes);
        if (loseUploadResponse) {
          loseUploadResponse = false;
          throw new Error("Fixture lost the upload response");
        }
        return { key };
      },
      get: async (key: string) => {
        const bytes = objects.get(key);
        return bytes
          ? { size: bytes.byteLength, body: new Response(bytes).body }
          : null;
      },
      delete: async (keys: string[]) => {
        for (const key of keys) objects.delete(key);
      },
    } as unknown as WorkerEnv["FILE_UPLOADS"],
    PROFILE_PHOTOS: {
      get: async (key: string) =>
        key === photoKey ? { body: new Response(photoBytes).body } : null,
    } as unknown as WorkerEnv["PROFILE_PHOTOS"],
    INBOX_UPDATES: {
      getByName: () => ({
        fetch: async (_url: string, init: RequestInit) => {
          sockets.push(makeSocket(new Headers(init.headers)));
          return new Response(null, { status: 204 });
        },
        publish: (change: WorkspaceChange, accountId: string) =>
          publishWorkspaceChange(env.DB, sockets, change, accountId),
      }),
    } as unknown as WorkerEnv["INBOX_UPDATES"],
  });
  const owner = cookies(await signIn(password));
  const email = "colleague@example.net";
  expect((await call(invitationsPath, { email }, owner)).status).toBe(201);
  const invitation = new URL(messages.at(-1)!.text.match(/https:\/\/\S+/u)![0]);
  const newPassword = "project chat fixture passphrase";
  vi.stubGlobal("fetch", async () => new Response(""));
  try {
    expect(
      (
        await call(redeemInvitationPath, {
          secret: invitation.hash.slice(1),
          newPassword,
        })
      ).status,
    ).toBe(204);
  } finally {
    vi.unstubAllGlobals();
  }
  const colleague = cookies(await signIn(newPassword, email));
  const projectId = crypto.randomUUID();
  const ineligible = crypto.randomUUID();
  db.run(
    `INSERT INTO task_projects (id, account_id, name, repository_url, base_branch, created_at) VALUES
    (?, 'owner', 'Lantern', 'https://github.com/example/lantern', 'main', 1),
    (?, 'owner', 'Other', 'https://example.net/repo', 'main', 2)`,
    [projectId, ineligible],
  );
  const issueToken = () => {
    const token =
      "one_" +
      Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
        "base64url",
      );
    db.run(
      `INSERT INTO cli_tokens (id, owner_id, label, digest, created_at, scopes)
      VALUES (?, 'owner', 'Fixture', ?, ?, ?)`,
      [
        crypto.randomUUID(),
        Bun.CryptoHasher.hash("sha256", token, "hex"),
        Date.now(),
        JSON.stringify(taskRunnerScopes),
      ],
    );
    return token;
  };
  const token = issueToken();
  const otherRunner = issueToken();
  const bearer = (secret: string) => ({ authorization: `Bearer ${secret}` });
  async function connect(path: string, headers: Record<string, string>) {
    expect(
      (
        await request(path, {
          headers: { ...headers, upgrade: "websocket", origin },
        })
      ).status,
    ).toBe(204);
    return sockets.at(-1)!;
  }
  const ownerSocket = await connect(workspaceEventsPath, { cookie: owner });
  const colleagueSocket = await connect(workspaceEventsPath, {
    cookie: colleague,
  });
  const runnerSocket = await connect(taskRunnerEventsPath, bearer(token));
  const runner = (path: string, body: object, credential = token) =>
    request(path, {
      method: "POST",
      headers: { ...bearer(credential), "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const history = (suffix = "") =>
    call(chatMessagesApi(projectId) + suffix, undefined, owner).then(
      (response) => response.json(),
    );
  const action = (action: string, sequence: number | null) =>
    call(projectChatActionApi(projectId), { action, sequence }, owner);
  const post = (body: string, requestId = crypto.randomUUID()) =>
    call(chatMessagesApi(projectId), { requestId, body }, owner);
  const claim = (supportsImages = true) =>
    runner(projectChatClaimApi, { projectId, supportsImages });

  expect(await (await call(chatChannelsApi, undefined, owner)).json()).toEqual([
    { id: projectId, name: "Lantern", role: "project" },
  ]);
  expect(
    await (await call(chatChannelsApi, undefined, colleague)).json(),
  ).toEqual([]);
  expect(
    (await call(chatMessagesApi(projectId), undefined, colleague)).status,
  ).toBe(404);
  expect(
    (
      await call(
        chatMessagesApi(projectId),
        { requestId: crypto.randomUUID(), body: "No access" },
        colleague,
      )
    ).status,
  ).toBe(404);
  expect((await call(chatMembersApi(projectId), undefined, owner)).status).toBe(
    404,
  );
  expect(
    (
      await call(
        projectChatActionApi(projectId),
        { action: "refresh", sequence: null },
        colleague,
      )
    ).status,
  ).toBe(404);
  expect(
    (await runner(projectChatClaimApi, { projectId }, "invalid")).status,
  ).toBe(401);
  expect((await claim()).status).toBe(204);

  const requestId = crypto.randomUUID();
  const imageId = crypto.randomUUID();
  const jpegId = crypto.randomUUID();
  const imageIds = [imageId, jpegId];
  const sentImage = projectChatImageApi(projectId, 1, imageId);
  const runnerImage = projectChatRunnerImageApi(projectId, imageId);
  const stage = (
    id: string,
    bytes: Uint8Array<ArrayBuffer>,
    cookie = owner,
    name = "Beacon.png",
  ) =>
    request(projectChatStageImageApi(projectId, requestId, id), {
      method: "PUT",
      headers: {
        cookie,
        origin,
        [fileNameHeader]: name,
        "x-effect-auth-csrf": "1",
      },
      body: bytes,
    });
  const sendImages = (ids = imageIds, draft = requestId) =>
    call(
      chatMessagesApi(projectId),
      { requestId: draft, body: " ", imageIds: ids },
      owner,
    );

  expect((await post("")).status).toBe(400);
  expect((await stage(imageId, pngBytes, colleague)).status).toBe(404);
  expect(
    (await stage(imageId, new Uint8Array(imageUploadLimit + 1))).status,
  ).toBe(413);
  expect((await stage(imageId, new Uint8Array([1]))).status).toBe(415);
  expect((await stage(imageId, pngBytes)).status).toBe(503);
  expect((await sendImages()).status).toBe(422);
  expect((await stage(imageId, pngBytes)).status).toBe(204);
  expect(objects.size).toBe(1);
  expect((await call(sentImage, undefined, owner)).status).toBe(404);
  expect((await sendImages([imageId], crypto.randomUUID())).status).toBe(422);
  const discarded = crypto.randomUUID();
  expect((await stage(discarded, pngBytes)).status).toBe(204);
  db.run(
    "UPDATE file_objects SET expires_at = 0 WHERE key IN (SELECT object_key FROM project_chat_images WHERE id = ?)",
    [discarded],
  );
  expect((await sendImages([imageId, discarded])).status).toBe(422);
  expect(await history()).toMatchObject({ messages: [] });
  await collectFileObjects(env.DB, env.FILE_UPLOADS);
  expect(objects.size).toBe(1);
  expect((await stage(jpegId, photoBytes, owner, "Entry.jpg")).status).toBe(
    204,
  );
  const sends = await Promise.all([
    sendImages([imageId, jpegId, imageId]),
    sendImages(),
  ]);
  expect(sends.map(({ status }) => status).sort()).toEqual([201, 204]);
  expect((await stage(imageId, pngBytes)).status).toBe(204);
  expect((await post("Duplicate", requestId)).status).toBe(204);
  expect((await post("Overlapping")).status).toBe(409);
  expect(await history()).toMatchObject({
    messages: [
      {
        sequence: 1,
        authorId: "owner",
        authorName: null,
        authorEmail: ownerEmail,
        authorPhoto: null,
        body: "",
        images: [
          { id: imageId, name: "Beacon.png" },
          { id: jpegId, name: "Entry.jpg" },
        ],
      },
    ],
    project: { turn: { status: "queued" } },
  });
  expect((await call(sentImage, undefined, colleague)).status).toBe(404);
  const screenshot = await call(sentImage, undefined, owner);
  expect(screenshot.headers.get("content-type")).toBe("image/png");
  expect(new Uint8Array(await screenshot.arrayBuffer())).toEqual(pngBytes);
  expect(
    (await runner(runnerImage, { sequence: 1, leaseId: crypto.randomUUID() }))
      .status,
  ).toBe(404);
  await awaitDeliveries();
  expect(ownerSocket.send).toHaveBeenCalledWith(chatChannelChanged(projectId));
  expect(colleagueSocket.send).not.toHaveBeenCalled();
  expect(runnerSocket.send).toHaveBeenCalledWith(projectChatQueued);
  expect(runnerSocket.send).not.toHaveBeenCalledWith(
    chatChannelChanged(projectId),
  );

  expect((await runner(projectChatClaimApi, {})).status).toBe(204);
  expect((await runner(projectChatClaimApi, { projectId })).status).toBe(204);
  const claims = await Promise.all([
    runner(projectChatClaimApi, { supportsImages: true }),
    claim(),
  ]);
  expect(claims.map(({ status }) => status).sort()).toEqual([200, 204]);
  const first = await claims.find(({ status }) => status === 200)!.json();
  const { leaseId, sessionId } = first;
  expect(first.imageIds).toEqual(imageIds);
  const imageLease = { sequence: 1, leaseId };
  expect((await runner(runnerImage, imageLease, otherRunner)).status).toBe(404);
  expect(
    (await runner(runnerImage, { ...imageLease, sequence: 2 })).status,
  ).toBe(404);
  expect(
    (await runner(projectChatRunnerImageApi(ineligible, imageId), imageLease))
      .status,
  ).toBe(404);
  const runnerScreenshot = await runner(runnerImage, imageLease);
  expect(new Uint8Array(await runnerScreenshot.arrayBuffer())).toEqual(
    pngBytes,
  );
  const revision = { branch: "main", commit: "a".repeat(40) };
  const batch = {
    projectId,
    sequence: 1,
    leaseId,
    reply: "src",
    activity: "Writing reply",
    outcome: "running",
    revision,
  };
  expect(
    await (await runner(projectChatEventsApi, batch, otherRunner)).json(),
  ).toBe("closed");
  expect(await (await runner(projectChatEventsApi, batch)).json()).toBe(
    "continue",
  );
  const sentAt = (await history()).messages[0].sentAt;
  expect(await history("?after=1")).toMatchObject({
    messages: [],
    project: {
      revision,
      turn: { sequence: 1, sentAt, status: "active", reply: "src" },
    },
  });

  const outputId = crypto.randomUUID();
  const output = projectChatImageApi(projectId, 2, outputId);
  const upload = (
    lease: string,
    credential = token,
    body = pngBytes,
    sequence = 1,
  ) =>
    request(projectChatRunnerUploadApi(projectId, sequence, lease, outputId), {
      method: "PUT",
      headers: { ...bearer(credential), [fileNameHeader]: "Navigation.png" },
      body,
    });
  expect((await upload(leaseId, otherRunner)).status).toBe(404);
  expect((await upload(leaseId, token, pngBytes, 3)).status).toBe(404);
  expect((await upload(leaseId, token, new Uint8Array([1]))).status).toBe(415);
  expect(
    (await upload(leaseId, token, new Uint8Array(imageUploadLimit + 1))).status,
  ).toBe(413);
  expect((await upload(leaseId)).status).toBe(204);
  expect((await call(output, undefined, owner)).status).toBe(404);
  db.run("UPDATE project_chat_turns SET lease_until = 0");
  expect((await runner(runnerImage, imageLease)).status).toBe(404);
  expect((await upload(leaseId)).status).toBe(404);
  expect(await history()).toMatchObject({
    project: { turn: { status: "interrupted" } },
  });
  expect((await action("retry", 1)).status).toBe(204);
  const retry = await (await claim()).json();
  expect(retry).toMatchObject({
    sessionId,
    sequence: 1,
    revision,
    body: "",
    imageIds,
  });
  expect(retry.leaseId).not.toBe(leaseId);
  expect(
    await (
      await runner(projectChatEventsApi, { ...batch, outcome: "completed" })
    ).json(),
  ).toBe("closed");
  const finish = {
    ...batch,
    leaseId: retry.leaseId,
    outcome: "completed",
    reply: "src/beacon.ts",
    imageIds: [outputId, outputId],
  };
  expect((await upload(retry.leaseId)).status).toBe(204);
  expect((await upload(retry.leaseId)).status).toBe(204);
  expect(objects.size).toBe(4);
  await runner(projectChatEventsApi, finish);
  await runner(projectChatEventsApi, finish);
  const capture = await call(output, undefined, owner);
  expect(capture.headers.get("content-type")).toBe("image/png");
  expect(new Uint8Array(await capture.arrayBuffer())).toEqual(pngBytes);
  expect((await call(output, undefined, colleague)).status).toBe(404);
  expect(
    (await call(projectChatImageApi(projectId, 1, outputId), undefined, owner))
      .status,
  ).toBe(404);
  db.run("UPDATE file_objects SET expires_at = 0 WHERE state = 'staged'");
  await collectFileObjects(env.DB, env.FILE_UPLOADS);
  expect(objects.size).toBe(3);
  expect(
    (await runner(runnerImage, { sequence: 1, leaseId: retry.leaseId })).status,
  ).toBe(404);
  expect((await sendImages()).status).toBe(204);
  db.run(
    `INSERT INTO people (id, account_id, name, photo, revision)
     VALUES (?, 'owner', 'Project Owner', ?, ?)`,
    [crypto.randomUUID(), photoKey, crypto.randomUUID()],
  );
  expect(await history()).toMatchObject({
    messages: [
      {
        sequence: 1,
        authorId: "owner",
        authorName: "Project Owner",
        authorEmail: ownerEmail,
        authorPhoto: photoKey,
        body: "",
      },
      {
        sequence: 2,
        authorId: "oru",
        authorName: "Oru",
        authorEmail: null,
        authorPhoto: null,
        body: "src/beacon.ts",
        revision,
        images: [{ id: outputId, name: "Navigation.png" }],
      },
    ],
    project: { turn: null },
  });
  const photo = chatAuthorPhotoApi(projectId, "owner", photoKey);
  expect((await call(photo, undefined, colleague)).status).toBe(404);
  const image = await call(photo, undefined, owner);
  expect(image.status).toBe(200);
  expect(image.headers.get("content-type")).toBe("image/jpeg");
  expect(new Uint8Array(await image.arrayBuffer())).toEqual(photoBytes);
  expect(
    (
      await call(
        chatAuthorPhotoApi(projectId, "oru", photoKey),
        undefined,
        owner,
      )
    ).status,
  ).toBe(404);

  expect((await post("What does it export?")).status).toBe(201);
  expect(await history("?after=2")).toMatchObject({
    messages: [
      { sequence: 3, authorName: "Project Owner", authorPhoto: photoKey },
    ],
  });
  const followup = await (await claim(false)).json();
  expect(followup).toMatchObject({
    sessionId,
    previousSequence: 1,
    sequence: 3,
    revision,
  });
  expect((await action("stop", 3)).status).toBe(204);
  const stopped = { ...batch, leaseId: followup.leaseId, sequence: 3 };
  expect(await (await runner(projectChatEventsApi, stopped)).json()).toBe(
    "stop",
  );
  await runner(projectChatEventsApi, { ...stopped, outcome: "stopped" });
  expect((await post("Never inspect this")).status).toBe(201);
  expect((await action("cancel", 5)).status).toBe(204);
  expect((await claim()).status).toBe(204);

  db.run("UPDATE task_projects SET base_branch = 'next' WHERE id = ?", [
    projectId,
  ]);
  expect((await action("refresh", null)).status).toBe(204);
  expect(await history()).toMatchObject({
    messages: [
      { sequence: 1 },
      { sequence: 2 },
      { sequence: 3 },
      { sequence: 5 },
    ],
    project: { turn: { status: "queued" }, revision: null },
  });
  const refreshed = await (await claim()).json();
  expect(refreshed).toMatchObject({
    previousSequence: null,
    revision: null,
    project: { baseBranch: "next" },
  });
  expect(refreshed.sessionId).not.toBe(sessionId);
  expect(refreshed.body).toBe("");
  const newRevision = { branch: "next", commit: "b".repeat(40) };
  await runner(projectChatEventsApi, {
    ...batch,
    sequence: refreshed.sequence,
    leaseId: refreshed.leaseId,
    outcome: "completed",
    revision: newRevision,
    reply: "",
  });
  expect((await post("Inspect the new branch")).status).toBe(201);
  expect(await (await claim()).json()).toMatchObject({
    sessionId: refreshed.sessionId,
    previousSequence: null,
    revision: newRevision,
  });
}, 20_000);
