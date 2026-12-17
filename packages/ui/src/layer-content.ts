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
        // Keep the original nodes, including their controls and listeners.
        yield* Effect.acquireRelease(
          Effect.sync(() => container.append(content)),
          () => Effect.sync(() => parking.append(content)),
        );
      }),
    ),
);
