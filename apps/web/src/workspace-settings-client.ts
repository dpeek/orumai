import { Effect, Schema } from "effect";
import { itemsAccountHeader } from "./item-sync-contract.ts";
import {
  workspaceApi,
  WorkspaceDetail,
  WorkspaceList,
  workspacesApi,
} from "./workspaces-contract.ts";

const ResponseError = Schema.Struct({
  error: Schema.String,
  code: Schema.optionalKey(Schema.String),
});
const connectionError = "Could not connect to Workspaces. Try again.";

class WorkspaceRequestError {
  constructor(
    readonly error: string,
    readonly status?: number,
    readonly code?: string,
  ) {}
}

const workspaceSettingsRequest = <A>(
  accountId: string,
  path: string,
  decode: (response: Response) => Promise<A>,
  mutation?: { method: "POST" | "DELETE"; body?: object },
) =>
  Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(path, {
        signal,
        headers: {
          [itemsAccountHeader]: accountId,
          ...(mutation ? { "x-effect-auth-csrf": "1" } : {}),
          ...(mutation?.body ? { "content-type": "application/json" } : {}),
        },
        method: mutation?.method,
        body: mutation?.body ? JSON.stringify(mutation.body) : undefined,
      });
      if (response.ok) return decode(response);
      const body: unknown = await response.json().catch(() => undefined);
      const detail = Schema.is(ResponseError)(body) ? body : undefined;
      throw new WorkspaceRequestError(
        detail?.error ?? connectionError,
        response.status,
        detail?.code,
      );
    },
    catch: (error) =>
      error instanceof WorkspaceRequestError
        ? error
        : new WorkspaceRequestError(connectionError),
  });

const decode =
  <A>(schema: Schema.Decoder<A>) =>
  async (response: Response) =>
    Schema.decodeUnknownSync(schema)(await response.json());

export const loadWorkspaceList = (accountId: string) =>
  workspaceSettingsRequest(accountId, workspacesApi, decode(WorkspaceList));

export const loadWorkspaceDetail = (accountId: string, id: string) =>
  workspaceSettingsRequest(
    accountId,
    workspaceApi(id),
    decode(WorkspaceDetail),
  );

export const changeWorkspaceSettings = (
  accountId: string,
  path: string,
  method: "POST" | "DELETE",
  body?: object,
) =>
  workspaceSettingsRequest(accountId, path, async () => undefined, {
    method,
    body,
  });
