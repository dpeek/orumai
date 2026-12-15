import { Schema } from "effect";
import { ItemId, Tag } from "./items-contract.ts";
import { ItemSource } from "./item-sync-contract.ts";
import { WorkspaceId, workspaceIdHeader } from "./workspaces-contract.ts";

export const creationDestinationsApi = "/api/creation-destinations";
export const creationProjectHeader = "x-orumai-creation-project";
export const creationRequestHeader = "x-orumai-creation-request";
export const creationAudienceHeader = "x-orumai-creation-audience";
export const creationAccessHeader = "x-orumai-creation-access";
const accessRevision = Schema.optionalKey(ItemSource.fields.accessRevision);
export const CreationBinding = Schema.Struct({
  workspaceId: WorkspaceId,
  audience: Schema.String,
  initial: Schema.Boolean,
  accessRevision,
  projectId: Schema.optionalKey(ItemId),
});
export type CreationBinding = typeof CreationBinding.Type;

export const CreationWorkspace = Schema.Struct({
  id: WorkspaceId,
  name: Schema.String,
  initial: Schema.Boolean,
  audience: Schema.String,
  accessRevision,
});
export type CreationWorkspace = typeof CreationWorkspace.Type;
export const CreationWorkspaces = Schema.Array(
  Schema.Struct({
    ...CreationWorkspace.fields,
    projects: Schema.Array(Schema.Struct({ id: ItemId, name: Schema.String })),
    tags: Schema.Array(Tag),
  }),
);
export const privateAudience = "[]";

export const creationHeaders = (
  destination: CreationBinding | undefined,
): Record<string, string> =>
  destination
    ? {
        [workspaceIdHeader]: destination.workspaceId,
        [creationAudienceHeader]: destination.audience,
        ...(destination.accessRevision
          ? { [creationAccessHeader]: destination.accessRevision }
          : {}),
        ...(destination.projectId
          ? { [creationProjectHeader]: destination.projectId }
          : {}),
      }
    : {};

export const creationProblems = {
  choose: "Choose a writable workspace to continue.",
  conflict:
    "The selected workspace conflicts with the parent. Choose a project or parent in that workspace.",
  unavailable:
    "The destination or parent is unavailable for creation. Check your workspace access.",
  changed:
    "Workspace access or audience changed. Review the destination before trying again.",
} as const;

export const resolveDestination = (
  workspaces: readonly CreationWorkspace[],
  {
    explicit,
    parents = [],
    filter = [],
    global = false,
  }: {
    explicit?: string | undefined;
    parents?: readonly string[];
    filter?: readonly string[];
    global?: boolean;
  },
) => {
  const required = [...new Set(parents)];
  const [parent] = required;
  if (required.length > 1 || (parent && explicit && parent !== explicit))
    return { error: creationProblems.conflict };
  const selected = parent ?? explicit;
  if (selected)
    return (
      workspaces.find(({ id }) => id === selected) ?? {
        error: creationProblems.unavailable,
      }
    );

  const filtered = [...new Set(filter)];
  if (filtered.length === 1)
    return (
      workspaces.find(({ id }) => id === filtered[0]) ?? {
        error: creationProblems.unavailable,
      }
    );
  if (filtered.length > 1) return { error: creationProblems.choose };
  if (global) {
    const privateDefault = workspaces.find(
      ({ initial, audience }) => initial && audience === privateAudience,
    );
    if (privateDefault) return privateDefault;
  }
  if (workspaces.length === 1 && workspaces[0]!.audience === privateAudience)
    return workspaces[0]!;
  return { error: creationProblems.choose };
};

export const creationError = async (response: Response, fallback: string) => {
  const body: unknown = await response.json().catch(() => null);
  return body &&
    typeof body === "object" &&
    "error" in body &&
    typeof body.error === "string"
    ? body.error
    : fallback;
};

export const checkUploadDestination = async (
  accountId: string,
  destination: CreationBinding | undefined,
  signal: AbortSignal,
) => {
  if (!destination) return null;
  const response = await fetch(creationDestinationsApi, {
    signal,
    cache: "no-store",
    headers: { "x-orumai-items-account": accountId },
  });
  if (!response.ok) return creationProblems.changed;
  const workspaces = Schema.decodeUnknownSync(CreationWorkspaces)(
    await response.json(),
  );
  return workspaces.some(
    ({ id, audience, accessRevision }) =>
      id === destination.workspaceId &&
      audience === destination.audience &&
      (destination.accessRevision === undefined ||
        accessRevision === destination.accessRevision),
  )
    ? null
    : creationProblems.changed;
};
