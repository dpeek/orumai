import { Effect, Schema, Stream } from "effect";
import { Mount } from "effect/ui";

export const PlaceLayerContent = Mount.makeStream(
  "PlaceLayerContent",
  { beforeCommit: true, args: { id: Schema.String } },
  (container: HTMLDivElement, { id }) =>
    Stream.callback<never>(() =>
      Effect.gen(function* () {
        const content = container.ownerDocument.getElementById(id);
        const parking = content?.parentElement;
        if (!content || !parking) return;
        // FoldKit continues patching the original nodes after they move into the layer.
        yield* Effect.acquireRelease(
          Effect.sync(() => container.append(content)),
          () => Effect.sync(() => parking.append(content)),
        );
      }),
    ),
);
