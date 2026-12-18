import { fileURLToPath } from "node:url";
import { Schema } from "effect";
import { detectFilePreviewType } from "../../apps/web/src/file-preview-type.ts";
import { FileName } from "../../apps/web/src/files-contract.ts";
import {
  ImageMediaType,
  imageUploadLimit,
} from "../../apps/web/src/image-upload.ts";
import { markdownMediaReferences } from "../../apps/web/src/markdown-images.ts";

export type ReplyImage = {
  name: string;
  mediaType: typeof ImageMediaType.Type;
  bytes: Uint8Array<ArrayBuffer>;
};

export const imageBase64Limit = Math.ceil(imageUploadLimit / 3) * 4;

export function replyImage(base64: string, name?: string): ReplyImage | null {
  if (base64.length > imageBase64Limit) return null;
  try {
    const bytes = Uint8Array.fromBase64(base64);
    if (bytes.length > imageUploadLimit) return null;
    const mediaType = detectFilePreviewType(bytes);
    if (!Schema.is(ImageMediaType)(mediaType)) return null;
    return {
      bytes,
      mediaType,
      name: Schema.is(FileName)(name)
        ? name
        : mediaType === "image/png"
          ? "Image.png"
          : "Image.jpg",
    };
  } catch {
    return null;
  }
}

export const dataReplyImage = (url: string, name?: string) => {
  const match = /^data:image\/(?:png|jpeg);base64,(.*)$/iu.exec(url);
  return match ? replyImage(match[1]!, name) : null;
};

export const localImagePath = (url: string) => {
  try {
    const path = url.startsWith("file:")
      ? fileURLToPath(url)
      : decodeURIComponent(url.replace(/^sandbox:(?=\/)/u, ""));
    return !/^[\w+.-]+:|^\/\//u.test(path) && /\.(?:png|jpe?g)$/iu.test(path)
      ? path
      : null;
  } catch {
    return null;
  }
};

// Run within the same sandbox as run_command. Resolve only ordinary files
// inside the disposable checkout and bound reads even if a file grows.
export const readSessionImageScript = `
  import { constants } from "node:fs";
  import { open, realpath } from "node:fs/promises";
  import { isAbsolute, relative, resolve, sep } from "node:path";
  const [reference, limit] = process.argv.slice(1);
  const root = process.cwd();
  const path = resolve(root, reference);
  const within = relative(root, path);
  if (!within || isAbsolute(within) || within.split(sep).some(
    (part) => part === ".." || part.toLowerCase() === ".git",
  )) process.exit(1);
  try {
    if (await realpath(path) !== path) process.exit(1);
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.nlink !== 1 || info.size > Number(limit)) process.exit(1);
      const buffer = Buffer.alloc(Number(limit) + 1);
      let size = 0;
      while (size < buffer.length) {
        const { bytesRead } = await file.read(buffer, size, buffer.length - size);
        if (!bytesRead) break;
        size += bytesRead;
      }
      if (size <= Number(limit)) console.log(buffer.subarray(0, size).toString("base64"));
    } finally {
      await file.close();
    }
  } catch {
    process.exit(1);
  }
`;

export async function relayReplyImages(
  text: string,
  read: (path: string) => Promise<ReplyImage | null>,
  upload: (image: ReplyImage) => Promise<void>,
) {
  if (!text.includes("[")) return text;
  const replacements = new Map<number, { end: number; label: string }>();
  for (const { url, start, end, label, definition } of markdownMediaReferences(
    text,
  )) {
    const path = localImagePath(url);
    const image = path ? await read(path) : dataReplyImage(url);
    if (image) await upload(image);
    else if (!/^data:image\//iu.test(url)) continue;
    replacements.set(start, { end, label });
    if (definition)
      replacements.set(definition.start.offset!, {
        end: definition.end.offset!,
        label: "",
      });
  }
  let reply = "";
  let offset = 0;
  for (const [start, { end, label }] of [...replacements].sort(
    ([a], [b]) => a - b,
  )) {
    if (start < offset) continue;
    reply += text.slice(offset, start) + label;
    offset = end;
  }
  return reply + text.slice(offset);
}
