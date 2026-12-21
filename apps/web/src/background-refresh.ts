import { Effect, Schema, Stream } from "effect";

export const Model = Schema.Struct({
  active: Schema.Boolean,
  loading: Schema.Boolean,
  revision: Schema.Int,
});
type Model = typeof Model.Type;

export const initial: Model = { active: false, loading: false, revision: 0 };

export const reconcile = (model: Model, active: boolean, reset: boolean) =>
  !reset && model.active === active
    ? model
    : { active, loading: false, revision: model.revision + 1 };

export const reveal = (model: Model, revision: number): Model =>
  model.active && model.revision === revision
    ? { ...model, loading: true }
    : model;

export const delay = (active: boolean, revision: number) =>
  active
    ? Stream.fromEffect(Effect.sleep("700 millis").pipe(Effect.as(revision)))
    : Stream.empty;
