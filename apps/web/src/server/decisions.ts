import type { D1Database } from "@cloudflare/workers-types";
import { taskRunnerScope } from "@orumai/core/cli-auth";
import { ByteSize, Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import {
  AutomaticPlanningClaim,
  AutomaticPlanningRequest,
  DecisionCommand,
  DecisionsSnapshot,
  PlanningClaim,
  PlanningResult,
  automaticPlanningApi,
  decisionsApi,
  decisionsChanged,
  planningClaimApi,
  planningQueued,
  planningResultApi,
  planningVersionHeader,
} from "../decisions-contract.ts";
import { itemsAccountHeader } from "../item-sync-contract.ts";
import { tasksChanged } from "../tasks-contract.ts";
import { jsonError, privateHeaders } from "./api-response.ts";
import { ownerId, type authHttp } from "./auth.ts";
import {
  checkAutomaticPlanning,
  finishAutomaticPlanning,
  startAutomaticPlanning,
} from "./automatic-planning.ts";
import {
  insufficientCliScopeResponse,
  invalidTokenResponse,
  requireCliScope,
} from "./cli-tokens.ts";
import { applyDecision, readDecisions } from "./decisions-store.ts";
import { claimPlanning, finishPlanning } from "./planning-jobs.ts";
import { requireWorkspaceActor } from "./workspace-access.ts";

const readBody = <A>(schema: Schema.Decoder<A>) =>
  HttpServerRequest.schemaBodyJson(schema).pipe(
    Effect.provideService(
      HttpServerRequest.MaxBodySize,
      ByteSize.kibibytes(192),
    ),
    Effect.option,
  );
const noContent = () =>
  HttpServerResponse.empty({ status: 204, headers: privateHeaders });

export function decisionRoutes(
  http: ReturnType<typeof authHttp>,
  {
    DB: db,
    FILE_UPLOADS: files,
  }: { DB: D1Database } & Pick<WorkerEnv, "FILE_UPLOADS">,
  wake: (
    change:
      typeof planningQueued | typeof tasksChanged | typeof decisionsChanged,
  ) => void,
) {
  const snapshot = (write: boolean) =>
    Effect.gen(function* () {
      const actor = yield* requireWorkspaceActor;
      const request = yield* HttpServerRequest.HttpServerRequest;
      if (
        actor.accountId !== ownerId ||
        request.headers[itemsAccountHeader] !== ownerId
      )
        return yield* jsonError(403, "Decisions require the owner account.");
      if (write) {
        const input = yield* readBody(DecisionCommand);
        if (input._tag === "None")
          return yield* jsonError(400, "Invalid decision request.");
        const result = yield* Effect.tryPromise(() =>
          applyDecision(db, actor, input.value),
        );
        if (result === "conflict")
          return yield* jsonError(
            409,
            "The plan changed or a request is already in progress. Refresh and try again.",
          );
        if (
          result === "queued" ||
          [
            "setAutomaticPlanning",
            "createGoal",
            "updateGoal",
            "answer",
            "decline",
          ].includes(input.value.action)
        )
          wake(planningQueued);
        if (result === "approved") wake(tasksChanged);
        wake(decisionsChanged);
      }
      const data = yield* Effect.tryPromise(() => readDecisions(db, actor));
      return yield* HttpServerResponse.schemaJson(DecisionsSnapshot)(data, {
        headers: privateHeaders,
      });
    }).pipe(
      Effect.catchTags({
        AuthenticationRequired: () => jsonError(401, "Sign in required."),
        WorkspaceAccountMismatch: () =>
          jsonError(403, "The active account changed."),
      }),
    );

  const claim = Effect.gen(function* () {
    const token = yield* requireCliScope(taskRunnerScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const result = yield* Effect.tryPromise(() =>
      claimPlanning(
        db,
        files,
        token.id,
        request.headers[planningVersionHeader] === "3",
      ),
    );
    if (result) wake(decisionsChanged);
    return result
      ? yield* HttpServerResponse.schemaJson(PlanningClaim)(result, {
          headers: privateHeaders,
        })
      : noContent();
  });
  const complete = Effect.gen(function* () {
    const token = yield* requireCliScope(taskRunnerScope);
    const input = yield* readBody(PlanningResult);
    if (input._tag === "None")
      return yield* jsonError(400, "Invalid planning result.");
    const saved = yield* Effect.tryPromise(() =>
      finishPlanning(db, token.id, input.value),
    );
    if (saved) wake(decisionsChanged);
    return saved
      ? noContent()
      : yield* jsonError(409, "Planning lease unavailable.");
  });
  const automatic = Effect.gen(function* () {
    const token = yield* requireCliScope(taskRunnerScope);
    const body = yield* readBody(AutomaticPlanningRequest);
    if (body._tag === "None")
      return yield* jsonError(400, "Invalid automatic planning request.");
    const input = body.value;
    // Only runners that check local and Codex capacity may reserve a new
    // automatic turn. Older runners can still report an outstanding result.
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (
      (input.action === "check" || input.action === "start") &&
      request.headers[planningVersionHeader] !== "4"
    )
      return noContent();
    if (input.action === "check") {
      const available = yield* Effect.tryPromise(() =>
        checkAutomaticPlanning(db, token.id, input),
      );
      return available
        ? HttpServerResponse.empty({ status: 200, headers: privateHeaders })
        : noContent();
    }
    if (input.action === "start") {
      const claim = yield* Effect.tryPromise(() =>
        startAutomaticPlanning(db, token.id, input),
      );
      return claim
        ? yield* HttpServerResponse.schemaJson(AutomaticPlanningClaim)(claim, {
            headers: privateHeaders,
          })
        : noContent();
    }
    const saved = yield* Effect.tryPromise(() =>
      finishAutomaticPlanning(db, token.id, input),
    );
    // An otherwise quiet turn can make earlier inspections out of date.
    if (saved && input.action === "finish") wake(decisionsChanged);
    return saved
      ? noContent()
      : yield* jsonError(409, "Automatic planning lease unavailable.");
  });
  const runnerErrors = {
    InvalidCliToken: invalidTokenResponse,
    InsufficientCliScope: insufficientCliScopeResponse,
  };
  const write = http
    .protect(snapshot(true))
    .pipe(
      Effect.catchTag("HookDenied", () =>
        jsonError(403, "Request not allowed."),
      ),
    );
  const handle = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.catch(() =>
        jsonError(503, "Decisions are unavailable. Try again."),
      ),
      Effect.withTracerEnabled(false),
    );
  return Layer.mergeAll(
    HttpRouter.add("GET", decisionsApi, handle(snapshot(false))),
    HttpRouter.add("POST", decisionsApi, handle(write)),
    HttpRouter.add(
      "POST",
      planningClaimApi,
      handle(claim.pipe(Effect.catchTags(runnerErrors))),
    ),
    HttpRouter.add(
      "POST",
      planningResultApi,
      handle(complete.pipe(Effect.catchTags(runnerErrors))),
    ),
    HttpRouter.add(
      "POST",
      automaticPlanningApi,
      handle(automatic.pipe(Effect.catchTags(runnerErrors))),
    ),
  );
}
