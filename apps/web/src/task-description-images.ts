import { Effect, Queue, Schema, Stream } from "effect";
import { Mount } from "foldkit";
import {
  readSessionChange,
  sessionChangeKey,
} from "./browser-session-change.ts";
import { detectFilePreviewType } from "./file-preview-type.ts";
import { ImageMediaType, imageUploadLimit } from "./image-upload.ts";
import { ItemId } from "./items-contract.ts";
import { taskAttachmentApi } from "./task-attachment-contract.ts";
import {
  beginTaskImageRead,
  resolveTaskImage,
  type TaskImage,
} from "./tasks-cache.ts";
import { TaskSnapshot, tasksAccountHeader } from "./tasks-contract.ts";
import { Message } from "./tasks.ts";

const requestImage = async (
  { accountId, taskId, imageId }: TaskImage,
  signal: AbortSignal,
) => {
  try {
    const response = await fetch(taskAttachmentApi(taskId, imageId), {
      cache: "no-store",
      redirect: "error",
      headers: { [tasksAccountHeader]: accountId },
      signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
    });
    if (response.status === 401 || response.status === 403)
      return { kind: "denied" } as const;
    if (response.status === 404) return { kind: "missing" } as const;
    if ([408, 429].includes(response.status) || response.status >= 500)
      return { kind: "unavailable" } as const;
    const type = response.headers.get("content-type");
    if (
      !response.ok ||
      !Schema.is(ImageMediaType)(type) ||
      Number(response.headers.get("content-length")) > imageUploadLimit
    )
      return { kind: "invalid" } as const;
    const body = await response.blob();
    if (
      body.size > imageUploadLimit ||
      body.type !== type ||
      detectFilePreviewType(
        new Uint8Array(await body.slice(0, 12).arrayBuffer()),
      ) !== type
    )
      return { kind: "invalid" } as const;
    return { kind: "loaded", body } as const;
  } catch {
    return { kind: "unavailable" } as const;
  }
};

export const RenderTaskImages = Mount.defineStream("RenderTaskImages", {
  args: {
    accountId: Schema.String,
    taskId: ItemId,
    version: TaskSnapshot.fields.version,
  },
  messages: [Message.ImageAccessDenied],
  execute: ({ element, accountId, taskId, version }) =>
    Stream.callback<typeof Message.ImageAccessDenied.Type>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const session = readSessionChange();
          const lifetime = new AbortController();
          const urls = new Map<HTMLImageElement, string>();
          const stop = () => {
            lifetime.abort();
            observer.disconnect();
            for (const [image, url] of urls) {
              image.removeAttribute("src");
              URL.revokeObjectURL(url);
            }
            urls.clear();
          };
          const onSessionChange = (event: StorageEvent) => {
            if (event.key === sessionChangeKey) stop();
          };
          const load = async (image: HTMLImageElement, imageId: string) => {
            const isCurrent = () =>
              !lifetime.signal.aborted &&
              image.isConnected &&
              readSessionChange() === session;
            if (!isCurrent()) return;
            const target = { accountId, taskId, version, imageId };
            const lease = await beginTaskImageRead(target, isCurrent).catch(
              () => undefined,
            );
            if (lease === null || !isCurrent()) return;
            const response = await requestImage(target, lifetime.signal);
            if (!isCurrent()) return;
            if (response.kind === "denied") {
              stop();
              Queue.offerUnsafe(
                queue,
                Message.ImageAccessDenied({ accountId }),
              );
              return;
            }
            const online = response.kind === "loaded" ? response.body : null;
            const body =
              lease === undefined
                ? online
                : await resolveTaskImage(
                    target,
                    lease,
                    response,
                    isCurrent,
                  ).catch(() => online);
            if (!body || !isCurrent()) return;
            const url = URL.createObjectURL(body);
            urls.set(image, url);
            image.src = url;
          };
          const observer = new IntersectionObserver(
            (entries) => {
              for (const { target, isIntersecting } of entries) {
                if (!isIntersecting || !(target instanceof HTMLImageElement))
                  continue;
                observer.unobserve(target);
                const imageId = target.dataset.taskImage;
                if (imageId) void load(target, imageId).catch(() => {});
              }
            },
            { rootMargin: "400px" },
          );
          for (const image of element.querySelectorAll("img[data-task-image]"))
            observer.observe(image);
          window.addEventListener("storage", onSessionChange);
          return () => {
            window.removeEventListener("storage", onSessionChange);
            stop();
          };
        }),
        (dispose) => Effect.sync(dispose),
      ).pipe(Effect.andThen(Effect.never)),
    ),
});
