import { Schema } from "effect";
import { ItemId } from "./items-contract.ts";
import {
  taskAttachmentApi,
  taskAttachmentsApi,
} from "./task-attachment-contract.ts";
import {
  markdownImageBlock,
  markdownImageId,
  markdownImageIds,
  markdownImageUrls,
  parseMarkdown,
  serializeImageBlock,
} from "./markdown-images.ts";
import { tasksApi } from "./tasks-contract.ts";

export const taskImageId = (taskId: string, url: string) =>
  markdownImageId(taskAttachmentsApi(taskId), url);

export const taskImageIds = (markdown: string, taskId: string) =>
  markdownImageIds(markdown, taskAttachmentsApi(taskId), true);

export const taskScreenshotMarkdown = (
  taskId: string,
  id: string,
  alt: string,
) =>
  serializeImageBlock({
    type: "image",
    url: taskAttachmentApi(taskId, id),
    alt,
  });

export const hasNewForeignTaskImages = (
  markdown: string,
  taskId: string,
  previous = "",
) => {
  const old = markdownImageUrls(previous);
  for (const url of markdownImageUrls(markdown)) {
    if (!url.startsWith(`${tasksApi}/`) || old.has(url)) continue;
    const [other, , attachment] = url.slice(tasksApi.length + 1).split("/");
    if (
      other !== taskId &&
      Schema.is(ItemId)(other) &&
      Schema.is(ItemId)(attachment) &&
      url === taskAttachmentApi(other, attachment)
    )
      return true;
  }
  return false;
};

export const omitTaskImageBlocks = (
  markdown: string,
  taskId: string,
  ids: ReadonlySet<string>,
) => {
  if (!ids.size) return markdown;
  let result = markdown;
  for (const block of parseMarkdown(markdown).children.reverse()) {
    const local = markdownImageBlock(block, taskAttachmentsApi(taskId));
    const start = block.position?.start.offset;
    const end = block.position?.end.offset;
    if (
      !local ||
      !ids.has(local.id) ||
      start === undefined ||
      end === undefined
    )
      continue;
    const before = result.slice(0, start);
    const after = result.slice(end);
    result = after
      ? before + after.replace(/^(?:\r?\n){1,2}/u, "")
      : before.replace(/(?:\r?\n){1,2}$/u, "");
  }
  return result;
};
