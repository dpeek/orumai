import { ByteSize, Effect, Schema } from "effect";
import { HttpServerRequest } from "effect/http";
import { detectFilePreviewType } from "../file-preview-type.ts";
import { ImageMediaType, imageUploadLimit } from "../image-upload.ts";

export const readImageUpload = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (Number(request.headers["content-length"]) > imageUploadLimit)
    return "tooLarge" as const;
  const body = yield* request.arrayBuffer.pipe(
    Effect.provideService(
      HttpServerRequest.MaxBodySize,
      ByteSize.bytes(imageUploadLimit),
    ),
    Effect.option,
  );
  if (body._tag === "None" || body.value.byteLength > imageUploadLimit)
    return "tooLarge" as const;
  const mediaType = detectFilePreviewType(new Uint8Array(body.value));
  if (!Schema.is(ImageMediaType)(mediaType)) return "unsupported" as const;
  return { bytes: body.value, mediaType } as const;
});
