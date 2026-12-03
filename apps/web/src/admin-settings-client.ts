import { Effect, Schema } from "effect";

const ApiError = Schema.Struct({ error: Schema.NonEmptyString });
class RequestRejected extends Error {}

export const adminRequest = <A>(
  path: string,
  fallback: string,
  decode: (response: Response) => Promise<A>,
  mutation?: {
    method: "POST" | "PUT" | "DELETE";
    body?: object;
    recoverConflict?: (body: unknown) => A | undefined;
  },
) =>
  Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(path, {
        signal,
        ...(mutation
          ? {
              method: mutation.method,
              headers: {
                "x-effect-auth-csrf": "1",
                ...(mutation.body
                  ? { "content-type": "application/json" }
                  : {}),
              },
              body: mutation.body ? JSON.stringify(mutation.body) : undefined,
            }
          : {}),
      });
      if (response.ok) return decode(response);
      const body: unknown = await response.json();
      if (response.status === 409) {
        const recovered = mutation?.recoverConflict?.(body);
        if (recovered !== undefined) return recovered;
      }
      throw new RequestRejected(Schema.decodeUnknownSync(ApiError)(body).error);
    },
    catch: (error) =>
      error instanceof RequestRejected ? error.message : fallback,
  });
