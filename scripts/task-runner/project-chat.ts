import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { Schema } from "effect";
import { fileNameHeader } from "../../apps/web/src/files-contract.ts";
import {
  ImageMediaType,
  imageUploadLimit,
} from "../../apps/web/src/image-upload.ts";
import {
  ProjectChatBatchResult,
  ProjectChatClaim,
  projectChatClaimApi,
  projectChatEventsApi,
  projectChatLeaseMs,
  projectChatRunnerImageApi,
  projectChatRunnerUploadApi,
  type ProjectChatBatch,
} from "../../apps/web/src/project-chat-contract.ts";
import type { ReplyImage } from "./project-chat-images.ts";
import { githubRepository } from "./git.ts";
import type { ChatRunner } from "./project-chat-session.ts";
import { runProjectChatCodex } from "./project-chat-codex.ts";
import { projectChatCheckout } from "./project-chat-repository.ts";
import type { ProjectTarget } from "./project-runner.ts";
import { previewFor } from "./run-preview.ts";
import type { QueueConnection } from "./queue.ts";

export function projectChatWorker(
  { origin, token, signal }: QueueConnection,
  targets: readonly Pick<ProjectTarget, "project" | "remote" | "repository">[],
  root: string,
  runner: ChatRunner,
  failed: (error: unknown) => void,
  active = new Set<string>(),
) {
  const request = async (
    path: string,
    body: object,
    signal: AbortSignal,
    timeoutMs = 4_000,
  ) => {
    const response = await fetch(new URL(path, origin), {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    });
    if (!response.ok)
      throw new Error(`Project chat request failed (${response.status}).`);
    return response;
  };
  const post = async (path: string, body: object, timeout: AbortSignal) => {
    const response = await request(path, body, timeout);
    return response.status === 204
      ? null
      : ((await response.json()) as unknown);
  };

  async function run(claim: typeof ProjectChatClaim.Type) {
    const stopped = new AbortController();
    const job = new AbortController();
    const work = AbortSignal.any([
      signal,
      job.signal,
      AbortSignal.timeout(10 * 60_000),
    ]);
    let reply = "";
    let activity: typeof ProjectChatBatch.Type.activity =
      "Preparing repository";
    let revision = claim.revision;
    let outcome: typeof ProjectChatBatch.Type.outcome = "running";
    const imageIds = new Map<string, string>();
    const upload = async ({ bytes, mediaType, name }: ReplyImage) => {
      const hash = Bun.CryptoHasher.hash("sha256", bytes, "hex");
      if (imageIds.has(hash)) return;
      const id = crypto.randomUUID();
      const path = projectChatRunnerUploadApi(
        claim.project.id,
        claim.sequence,
        claim.leaseId,
        id,
      );
      const activeLease = AbortSignal.any([work, stopped.signal]);
      for (let attempt = 0; ; attempt++) {
        const response = await fetch(new URL(path, origin), {
          method: "PUT",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": mediaType,
            [fileNameHeader]: encodeURIComponent(name),
          },
          body: bytes,
          redirect: "error",
          signal: AbortSignal.any([activeLease, AbortSignal.timeout(8_000)]),
        }).catch(() => null);
        if (response?.ok) {
          imageIds.set(hash, id);
          return;
        }
        await response?.body?.cancel();
        if (attempt === 2 || (response && response.status < 500))
          throw new Error("Could not upload the project chat image.");
        await setTimeout(400, undefined, { signal: activeLease });
      }
    };

    const checkpoint = () => ({
      projectId: claim.project.id,
      leaseId: claim.leaseId,
      sequence: claim.sequence,
      activity,
      reply,
      ...(outcome === "completed" && imageIds.size
        ? { imageIds: [...imageIds.values()] }
        : {}),
      revision,
      outcome,
    });

    const send = async (batch: ReturnType<typeof checkpoint>) =>
      Schema.decodeUnknownSync(ProjectChatBatchResult)(
        await post(projectChatEventsApi, batch, signal),
      );

    const heartbeatDone = new AbortController();
    const pump = (async () => {
      let lastSentAt = Date.now();
      let last = JSON.stringify(checkpoint());
      while (
        !work.aborted &&
        !heartbeatDone.signal.aborted &&
        !stopped.signal.aborted
      ) {
        const batch = checkpoint();
        const serialized = JSON.stringify(batch);
        if (serialized !== last || Date.now() - lastSentAt >= 2_000) {
          try {
            const result = await send(batch);
            last = serialized;
            lastSentAt = Date.now();
            if (result === "stop") stopped.abort();
            if (result === "closed") job.abort();
          } catch (error) {
            if (Date.now() - lastSentAt >= projectChatLeaseMs - 5_000) {
              job.abort();
              throw error;
            }
          }
        }
        await setTimeout(400, undefined, {
          signal: heartbeatDone.signal,
        }).catch(() => undefined);
      }
    })().catch(failed);

    try {
      const repository = githubRepository(claim.project.repositoryUrl);
      const target = targets.find(
        (candidate) =>
          candidate.project.id === claim.project.id &&
          candidate.repository === repository,
      );
      const remote = target?.remote ?? claim.project.repositoryUrl;
      const workspace = await projectChatCheckout(
        root,
        claim,
        remote,
        AbortSignal.any([work, stopped.signal]),
      );
      revision = workspace.revision;
      let previewUrl: string | undefined;
      let publishDraft: ((sha: string) => Promise<void>) | undefined;
      try {
        const preview = await previewFor(repository, "chat");
        if (preview) {
          publishDraft = async (sha) => preview.pin(workspace.checkout, sha);
          await publishDraft(workspace.draft);
          previewUrl = preview.url;
        }
      } catch (error) {
        failed(error);
      }
      const imageUrls = [];
      for (const imageId of claim.imageIds ?? []) {
        const response = await request(
          projectChatRunnerImageApi(claim.project.id, imageId),
          { sequence: claim.sequence, leaseId: claim.leaseId },
          AbortSignal.any([work, stopped.signal]),
          30_000,
        );
        const mediaType = response.headers.get("content-type");
        if (
          !Schema.is(ImageMediaType)(mediaType) ||
          Number(response.headers.get("content-length")) > imageUploadLimit
        ) {
          await response.body?.cancel();
          throw new Error("Project chat returned an invalid screenshot.");
        }
        const bytes = await response.bytes();
        if (!bytes.length || bytes.length > imageUploadLimit)
          throw new Error("Project chat returned an invalid screenshot.");
        imageUrls.push(`data:${mediaType};base64,${bytes.toBase64()}`);
      }
      // Refresh claims pin a new checkout without injecting a prompt into its thread.
      const answer =
        claim.body === "" && !imageUrls.length
          ? ""
          : await runProjectChatCodex(
              { ...workspace, previewUrl, publishDraft, runner },
              { ...claim, imageUrls },
              {
                signal: work,
                stop: stopped.signal,
                upload,
                progress: (status, partial) => {
                  activity = status;
                  if (partial !== undefined) reply = partial;
                },
              },
            );
      if (answer !== null && !stopped.signal.aborted && !work.aborted) {
        outcome = "completed";
        reply = answer;
      } else {
        outcome = stopped.signal.aborted ? "stopped" : "interrupted";
      }
    } catch (error) {
      outcome = stopped.signal.aborted ? "stopped" : "interrupted";
      if (!work.aborted && !stopped.signal.aborted) failed(error);
    } finally {
      heartbeatDone.abort();
      await pump;
    }
    // Snapshots are idempotent. Retry a response lost after the final write.
    for (let attempt = 0; !signal.aborted && !job.signal.aborted; attempt++) {
      try {
        await send(checkpoint());
        break;
      } catch (error) {
        if (attempt === 2) throw error;
        await setTimeout(400, undefined, { signal });
      }
    }
  }

  return {
    failed,
    async start() {
      const result = await post(
        projectChatClaimApi,
        { skip: [...active], supportsImages: true },
        signal,
      );
      if (result === null) return;
      const claim = Schema.decodeUnknownSync(ProjectChatClaim)(result);
      if (active.has(claim.project.id))
        throw new Error("Project chat is already active locally.");
      active.add(claim.project.id);
      return {
        done: run(claim).finally(() => {
          active.delete(claim.project.id);
        }),
      };
    },
  };
}

export const projectChatDirectory = (stateDirectory: string) =>
  join(stateDirectory, "project-chat");
