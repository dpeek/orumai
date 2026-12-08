import { Schema } from "effect";
import { detectFilePreviewType } from "./file-preview-type.ts";
import { FileName } from "./files-contract.ts";

export const imageUploadLimitMiB = 5;
export const imageUploadLimit = imageUploadLimitMiB * 1024 * 1024;
export const ImageMediaType = Schema.Literals(["image/png", "image/jpeg"]);
export const invalidImage = `Choose a PNG or JPEG image up to ${imageUploadLimitMiB} MiB.`;

export const imageUploadName = (file: File) =>
  file.name || (file.type === "image/jpeg" ? "Image.jpg" : "Image.png");

export const imageUploadError = (file: File, name: string) =>
  file.size === 0 || file.size > imageUploadLimit
    ? invalidImage
    : !Schema.is(FileName)(name)
      ? "Rename the image and try again."
      : null;

export const validateImageUpload = async (file: File) => {
  const name = imageUploadName(file);
  const error = imageUploadError(file, name);
  if (error) return error;
  try {
    const mediaType = detectFilePreviewType(
      new Uint8Array(await file.slice(0, 8).arrayBuffer()),
    );
    return Schema.is(ImageMediaType)(mediaType)
      ? ({ name, mediaType } as const)
      : invalidImage;
  } catch {
    return "Could not read the image. Try inserting it again.";
  }
};
