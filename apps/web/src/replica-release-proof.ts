import { Schema } from "effect";
import { WorkspaceId } from "./workspaces-contract.ts";

export const replicaProbePath = "/api/health/replicas";
export const replicaProbeHeader = "orumai-release-proof";
export const replicaProbeWorkspace = "workspace";
// The Worker resolves this signed selector without disclosing a workspace ID.
export const replicaProbeIndependent = "independent";

const isWorkspaceId = Schema.is(WorkspaceId);
const encode = new TextEncoder();
const keyFor = (secret: string, usage: KeyUsage) =>
  crypto.subtle.importKey(
    "raw",
    encode.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    [usage],
  );
const payload = (sha: string, now: number, workspaceId?: string) =>
  encode.encode(
    `POST ${replicaProbePath}\n${sha}\n${now}${
      workspaceId === undefined ? "" : `\n${workspaceId}`
    }`,
  );

export const signReplicaProbe = async (
  secret: string,
  sha: string,
  now = Date.now(),
  workspaceId?: string,
) => {
  const mac = new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      await keyFor(secret, "sign"),
      payload(sha, now, workspaceId),
    ),
  );
  return `${now}.${btoa(String.fromCharCode(...mac))}`;
};

export const verifyReplicaProbe = async (
  request: Request,
  secret: string,
  sha: string,
  now = Date.now(),
) => {
  const match = /^(\d{13})\.([A-Za-z0-9+/]{43}=)$/.exec(
    request.headers.get(replicaProbeHeader) ?? "",
  );
  if (!match) return false;
  const issued = Number(match[1]);
  if (Math.abs(now - issued) > 30_000) return false;
  const scopes = new URL(request.url).searchParams.getAll(
    replicaProbeWorkspace,
  );
  const [workspaceId] = scopes;
  if (
    scopes.length &&
    (scopes.length !== 1 ||
      (workspaceId !== replicaProbeIndependent && !isWorkspaceId(workspaceId)))
  )
    return false;
  const mac = Uint8Array.from(atob(match[2]!), (character) =>
    character.charCodeAt(0),
  );
  return crypto.subtle.verify(
    "HMAC",
    await keyFor(secret, "verify"),
    mac,
    payload(sha, issued, workspaceId),
  );
};
