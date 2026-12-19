import { Effect, Schema, Stream } from "effect";
import { Mount } from "effect/ui";
import type { HtmlBuilder } from "foldkit/html";

export const layerContentMarker = "data-orumai-layer-content";
export const layerContentAttribute = <Message>(h: HtmlBuilder<Message>) =>
  h.Attribute(layerContentMarker, "");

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
