import { expect, it } from "@effect/vitest";
import { Effect, Fiber, Stream } from "effect";
import { TestClock } from "effect/testing";
import * as Background from "./background-refresh.ts";

it.effect(
  "shows only sustained background activity and cancels old delays",
  () =>
    Effect.gen(function* () {
      let state = Background.initial;
      const start = () => {
        state = Background.reconcile(state, true, false);
        return Background.delay(state.active, state.revision).pipe(
          Stream.runForEach((revision) =>
            Effect.sync(() => {
              state = Background.reveal(state, revision);
            }),
          ),
          Effect.forkScoped,
        );
      };

      const short = yield* start();
      const shortRevision = state.revision;
      yield* TestClock.adjust("250 millis");
      state = Background.reconcile(state, false, false);
      yield* Fiber.interrupt(short);
      yield* TestClock.adjust("450 millis");
      expect(state.loading).toBe(false);

      yield* start();
      expect(Background.reveal(state, shortRevision)).toBe(state);
      yield* TestClock.adjust("500 millis");
      const first = state;
      // Mail joins Soup before the threshold. The aggregate stays active.
      state = Background.reconcile(state, true, false);
      expect(state).toBe(first);
      yield* TestClock.adjust("199 millis");
      expect(state.loading).toBe(false);
      yield* TestClock.adjust("1 millis");
      expect(state.loading).toBe(true);
      yield* TestClock.adjust("1300 millis");
      // Soup finishes while Mail is still refreshing.
      state = Background.reconcile(state, true, false);
      expect(state.loading).toBe(true);
      yield* TestClock.adjust("2 seconds");
      state = Background.reconcile(state, false, false);
      expect(state.loading).toBe(false);

      const pending = yield* start();
      const oldSession = state.revision;
      yield* TestClock.adjust("500 millis");
      state = Background.reconcile(state, false, true);
      yield* Fiber.interrupt(pending);
      yield* start();
      yield* TestClock.adjust("200 millis");
      expect(Background.reveal(state, oldSession)).toBe(state);
      expect(state.loading).toBe(false);
      yield* TestClock.adjust("500 millis");
      expect(state.loading).toBe(true);
    }),
);
