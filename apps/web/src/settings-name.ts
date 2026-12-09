import { Effect, Schema } from "effect";
import { Command } from "foldkit";
import { defineMessageUnion } from "foldkit/message";
import {
  PersonId,
  personNameLimit,
  ProfileName,
  SelfProfile,
  selfProfilePath,
} from "./people-contract.ts";
import {
  teamApi,
  TeamDetail,
  TeamId,
  TeamName,
  TeamNameInput,
  teamNameLimit,
} from "./teams-contract.ts";

const Target = Schema.Union([
  Schema.TaggedStruct("Account", {}),
  Schema.TaggedStruct("Team", { id: TeamId }),
]);
export type Target = typeof Target.Type;
export const account = { _tag: "Account" } as const;
export const team = (id: string) => ({ _tag: "Team", id }) as const;

const NameVersion = Schema.Struct({
  name: Schema.String,
  revision: Schema.Union([PersonId, TeamName.fields.revision]),
});
type NameVersion = typeof NameVersion.Type;

const Snapshot = Schema.Union([SelfProfile, TeamName]);
type Snapshot = typeof Snapshot.Type;

const Recovery = Schema.Union([
  Schema.TaggedStruct("Conflict", {}),
  Schema.TaggedStruct("Failed", {
    error: Schema.String,
    attempted: Schema.String,
  }),
]);

export const Draft = Schema.Struct({
  value: Schema.String,
  base: NameVersion,
  timer: Schema.NullOr(Schema.String),
  flight: Schema.NullOr(
    Schema.Struct({
      request: Schema.String,
      name: Schema.String,
      checking: Schema.Boolean,
    }),
  ),
  recovery: Schema.NullOr(Recovery),
});
export type Draft = typeof Draft.Type;

const Outcome = Schema.Union([
  Schema.TaggedStruct("Saved", { snapshot: Snapshot }),
  Schema.TaggedStruct("Checked", { snapshot: Snapshot }),
  Schema.TaggedStruct("Failed", { error: Schema.String }),
  Schema.TaggedStruct("SignedOut", {}),
]);

export const Message = defineMessageUnion({
  Edited: { value: Schema.String },
  Debounced: { timer: Schema.String },
  Flush: {},
  Retry: {},
  ApplyEdit: {},
  UseSavedValue: {},
  Finished: { request: Schema.String, outcome: Outcome },
});
export type Message = typeof Message.Type;

const debounce = Command.define("DebounceSettingsName", {
  args: { timer: Schema.String },
  messages: [Message.Debounced],
  execute: (args) => Effect.sleep(500).pipe(Effect.as(Message.Debounced(args))),
});

const failure = "Could not save the name. Try again.";
const removed = "You no longer have access to change this name.";

const persist = Command.define("PersistSettingsName", {
  args: {
    request: Schema.String,
    target: Target,
    name: Schema.String,
    revision: NameVersion.fields.revision,
    checking: Schema.Boolean,
  },
  messages: [Message.Finished],
  execute: ({ request, target, name, revision, checking }) =>
    Effect.promise(async (cancelled) => {
      const signal = AbortSignal.any([cancelled, AbortSignal.timeout(15_000)]);
      const finish = (outcome: typeof Outcome.Type) =>
        Message.Finished({ request, outcome });
      const rejected = (response: Response) =>
        finish(
          response.status === 401
            ? { _tag: "SignedOut" }
            : {
                _tag: "Failed",
                error: [403, 404].includes(response.status) ? removed : failure,
              },
        );
      const url = target._tag === "Team" ? teamApi(target.id) : selfProfilePath;
      try {
        if (!checking) {
          const response = await fetch(url, {
            method: target._tag === "Team" ? "PATCH" : "PUT",
            headers: {
              "content-type": "application/json",
              "x-effect-auth-csrf": "1",
            },
            body: JSON.stringify({ name, revision }),
            signal,
          });
          if (response.ok) {
            const snapshot =
              target._tag === "Team"
                ? Schema.decodeUnknownSync(TeamName)(await response.json())
                : Schema.decodeUnknownSync(SelfProfile)(await response.json());
            return finish({ _tag: "Saved", snapshot });
          }
          if (response.status !== 409) return rejected(response);
        }

        const response = await fetch(url, { cache: "no-store", signal });
        if (!response.ok) return rejected(response);
        if (target._tag === "Account")
          return finish({
            _tag: "Checked",
            snapshot: Schema.decodeUnknownSync(SelfProfile)(
              await response.json(),
            ),
          });
        const detail = Schema.decodeUnknownSync(TeamDetail)(
          await response.json(),
        );
        if (detail.role !== "owner")
          return finish({ _tag: "Failed", error: removed });
        return finish({
          _tag: "Checked",
          snapshot: { name: detail.name, revision: detail.revision },
        });
      } catch {
        return finish({ _tag: "Failed", error: failure });
      }
    }),
});

const validated = (target: Target, value: string) =>
  Schema.decodeUnknownOption(
    target._tag === "Team" ? TeamNameInput : ProfileName,
  )(value);

export const validationMessage = (target: Target, value: string) => {
  if (validated(target, value)._tag === "Some") return null;
  if (target._tag === "Account")
    return `Use at most ${personNameLimit} characters.`;
  return value.trim() === ""
    ? "Enter a team name."
    : `Use at most ${teamNameLimit} characters.`;
};

const sessionEnded = "Your session ended. Retry to save your edit.";

const failed = (draft: Draft, error: string, attempted: string): Draft => ({
  ...draft,
  flight: null,
  timer: null,
  recovery: { _tag: "Failed", error, attempted },
});

export const accessRemoved = (draft: Draft): Draft =>
  draft.flight
    ? draft
    : failed(
        draft,
        removed,
        draft.recovery?._tag === "Failed"
          ? draft.recovery.attempted
          : draft.value.trim(),
      );

export const pauseForSignIn = (draft: Draft): Draft =>
  draft.recovery && !draft.flight
    ? draft
    : failed(draft, sessionEnded, draft.flight?.name ?? draft.value.trim());

export const hasUnsavedChanges = (draft: Draft | null, target: Target) => {
  if (!draft) return false;
  const name = validated(target, draft.value);
  return Boolean(
    draft.flight ||
    draft.recovery ||
    name._tag === "None" ||
    name.value !== draft.base.name,
  );
};

type Result = {
  draft: Draft | null;
  commands?: ReadonlyArray<Command.Command<Message>>;
  snapshot?: Snapshot;
  signedOut?: boolean;
};

const start = (
  draft: Draft,
  target: Target,
  name: string,
  checking: boolean,
): Result => {
  const request = crypto.randomUUID();
  return {
    draft: { ...draft, flight: { request, name, checking } },
    commands: [
      persist({
        request,
        target,
        name,
        revision: draft.base.revision,
        checking,
      }),
    ],
  };
};

export const update = (
  draft: Draft | null,
  message: Message,
  target: Target,
  saved: NameVersion | null,
  blocked = false,
): Result => {
  const flush = (draft: Draft): Result => {
    const name = validated(target, draft.value);
    if (
      blocked ||
      draft.timer ||
      draft.flight ||
      draft.recovery ||
      name._tag === "None"
    )
      return { draft };
    return name.value === draft.base.name
      ? { draft: null }
      : start(draft, target, name.value, false);
  };

  if (message._tag === "Edited") {
    const base = draft?.base ?? saved;
    if (!base) return { draft };
    const value = message.value;
    const timer =
      draft?.recovery || validated(target, value)._tag === "None"
        ? null
        : crypto.randomUUID();
    return {
      draft: {
        base,
        flight: draft?.flight ?? null,
        recovery: draft?.recovery ?? null,
        value,
        timer,
      },
      ...(timer ? { commands: [debounce({ timer })] } : {}),
    };
  }
  if (!draft) return { draft };

  switch (message._tag) {
    case "Flush":
      return flush({ ...draft, timer: null });
    case "Debounced":
      return draft.timer === message.timer
        ? flush({ ...draft, timer: null })
        : { draft };
    case "Retry":
      return !blocked && !draft.flight && draft.recovery?._tag === "Failed"
        ? start(draft, target, draft.recovery.attempted, true)
        : { draft };
    case "ApplyEdit":
      return !draft.flight && draft.recovery?._tag === "Conflict"
        ? flush({ ...draft, recovery: null })
        : { draft };
    case "UseSavedValue":
      return !draft.flight && draft.recovery?._tag === "Conflict"
        ? { draft: null }
        : { draft };
    case "Finished": {
      const flight = draft.flight;
      if (message.request !== flight?.request) return { draft };
      const { outcome } = message;
      const fail = (error: string): Result => ({
        draft: failed(draft, error, flight.name),
      });
      if (outcome._tag === "SignedOut")
        return { ...fail(sessionEnded), signedOut: true };
      if (outcome._tag === "Failed") return fail(outcome.error);

      const { snapshot } = outcome;
      const { name, revision } = snapshot;
      const base = { name, revision };
      const latest = validated(target, draft.value);
      // A retry reads first so an already committed write can be acknowledged.
      // Any newer draft then uses the confirmed revision.
      if (
        outcome._tag === "Saved" ||
        (latest._tag === "Some" && latest.value === name) ||
        name === flight.name ||
        (flight.checking && revision === draft.base.revision)
      )
        return {
          ...flush({ ...draft, base, flight: null, recovery: null }),
          snapshot,
        };
      if (revision === draft.base.revision) return fail(failure);
      return {
        draft: {
          ...draft,
          base,
          flight: null,
          timer: null,
          recovery: { _tag: "Conflict" },
        },
        snapshot,
      };
    }
  }
};
