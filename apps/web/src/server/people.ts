import { withAccountObjectWrite } from "./account-object-writes.ts";
import { ByteSize, Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import {
  normalizePersonEmail,
  ContactKind,
  DeleteContactInput,
  DeletedContact,
  mailPeopleApiPath,
  peopleApiPath,
  PeopleList,
  Person,
  PersonDraft,
  PersonEmail,
  PersonId,
  PersonLookup,
  profilePhotoLimit,
  restoreContactPath,
  SelfProfile,
  SelfProfileDraft,
  selfProfilePath,
  selfProfilePhotoPath,
} from "../people-contract.ts";
import { jsonError, privateHeaders } from "./api-response.ts";
import { AppAuth, ownerId, type authHttp } from "./auth.ts";
import {
  itemsAccountHeader,
  itemsVersionHeader,
} from "../item-sync-contract.ts";
import {
  type ContactWriteScope,
  deleteContact,
  listPeople,
  listPeopleWithVersion,
  lookupContact,
  managedPersonAddresses,
  matchMailPeople,
  readContact,
  readMailProfile,
  readSelfProfile,
  readSelfPhotoKey,
  restoreContactWithVersion,
  writeProfileWithVersion,
  writeSelfProfile,
} from "./people-store.ts";
import {
  readableWorkspaceIndexes,
  requestedItemAccess,
  requireWorkspaceActor,
} from "./workspace-access.ts";

import { normalizeCompanyDomain } from "../company-domains.ts";
import type { NotifyItemChange } from "../workspace-change-contract.ts";
import { notifyInbox } from "./mail-delivery.ts";
import {
  defaultMailboxId,
  ensureDefaultMailbox,
  mailDatabase,
} from "./mailbox.ts";

type PeopleEnv = Pick<
  WorkerEnv,
  "DB" | "PROFILE_PHOTOS" | "INBOX_EMAIL_FROM" | "INBOX_UPDATES"
>;

const isId = Schema.is(PersonId);
const queryByEmail = HttpServerRequest.schemaSearchParams(
  Schema.Struct({
    email: Schema.optionalKey(PersonEmail),
    kind: Schema.optionalKey(ContactKind),
  }),
);
const requireAccount = Effect.gen(function* () {
  const auth = yield* AppAuth;
  return (yield* auth.requireSession).subjectId;
});
const routeErrors = {
  AuthenticationRequired: () => jsonError(401, "Sign in required"),
  UnknownError: () => jsonError(503, "Contacts are temporarily unavailable."),
};
const notFound = () => jsonError(404, "Contact not found");
const staleProfile = () =>
  jsonError(409, "This profile has changed. Reopen it and try again.");
const writeErrors = {
  ...routeErrors,
  HookDenied: () => jsonError(403, "Request not allowed"),
};
const contactWriteErrors = {
  ...writeErrors,
  WorkspaceAccountMismatch: routeErrors.AuthenticationRequired,
};
const contactHeaders = (version: number | null) =>
  version === null
    ? privateHeaders
    : { ...privateHeaders, [itemsVersionHeader]: String(version) };
const isAssignmentConflict = (error: unknown) =>
  error instanceof Error &&
  (error.message.includes(
    "UNIQUE constraint failed: person_addresses.owner_account_id, person_addresses.email",
  ) ||
    error.message.includes("UNIQUE constraint failed: company_domains.domain"));

const readPhotoBytes = (photo: string) => {
  try {
    const bytes = Uint8Array.fromBase64(photo);
    const size = bytes.byteLength;
    return size >= 5 &&
      size <= profilePhotoLimit &&
      bytes[0] === 0xff &&
      bytes[1] === 0xd8 &&
      bytes[2] === 0xff &&
      bytes[size - 2] === 0xff &&
      bytes[size - 1] === 0xd9
      ? bytes
      : null;
  } catch {
    return null;
  }
};

const removePhotoIfUnused = async (env: PeopleEnv, id: string, key: string) => {
  try {
    const used = await env.DB.prepare(
      `SELECT photo FROM people WHERE id = ?1 AND photo = ?2
       UNION ALL
       SELECT photo FROM contact_deletions WHERE id = ?1 AND photo = ?2 LIMIT 1`,
    )
      .bind(id, key)
      .first();
    if (!used) await env.PROFILE_PHOTOS.delete(key);
  } catch {
    console.warn("Could not clean up a profile photo");
  }
};

const saveWithPhoto = async <A>(
  env: PeopleEnv,
  id: string,
  previous: string | null,
  draft: string | null | undefined,
  save: (photo: string | null) => Promise<A | null>,
  defer: (work: Promise<unknown>) => void,
  accountId?: string,
) => {
  const bytes = draft ? readPhotoBytes(draft) : null;
  if (draft && !bytes) return { status: "photo" } as const;
  const uploaded = bytes ? crypto.randomUUID() : null;
  const photo = draft === undefined ? previous : uploaded;
  const uploadAndSave = async () => {
    if (bytes && uploaded)
      await env.PROFILE_PHOTOS.put(uploaded, bytes, {
        httpMetadata: { contentType: "image/jpeg" },
      });
    return save(photo);
  };
  try {
    const saved =
      uploaded && accountId
        ? await withAccountObjectWrite(
            env.DB,
            accountId,
            "photo",
            uploaded,
            uploadAndSave,
          )
        : await uploadAndSave();
    if (saved === null) {
      if (uploaded) defer(removePhotoIfUnused(env, id, uploaded));
      return { status: "stale" } as const;
    }
    if (previous && previous !== photo)
      defer(removePhotoIfUnused(env, id, previous));
    return { status: "ok", saved } as const;
  } catch (error) {
    if (uploaded) defer(removePhotoIfUnused(env, id, uploaded));
    throw error;
  }
};

const profileImage = (env: PeopleEnv, key: string, current: string | null) =>
  Effect.gen(function* () {
    if (key !== current) return yield* notFound();
    const image = yield* Effect.tryPromise(
      async () => await env.PROFILE_PHOTOS.get(key),
    );
    if (!image) return yield* notFound();
    return HttpServerResponse.fromWeb(
      new Response(image.body, {
        headers: {
          ...privateHeaders,
          "content-type": "image/jpeg",
          "x-content-type-options": "nosniff",
        },
      }),
    );
  });

export const collectDeletedContacts = async (
  env: Pick<PeopleEnv, "DB" | "PROFILE_PHOTOS">,
  now = Date.now(),
) => {
  const { results } = await env.DB.prepare(
    `UPDATE contact_deletions SET expires_at = 0
     WHERE id IN (
       SELECT id FROM contact_deletions WHERE expires_at <= ? ORDER BY expires_at LIMIT 100
     ) RETURNING receipt, photo`,
  )
    .bind(now)
    .all<{ receipt: string; photo: string | null }>();
  for (const { receipt, photo } of results) {
    try {
      if (photo) await env.PROFILE_PHOTOS.delete(photo);
      await env.DB.prepare("DELETE FROM contact_deletions WHERE receipt = ?")
        .bind(receipt)
        .run();
    } catch {
      console.warn("Could not clean up a deleted contact");
    }
  }
};

const savePerson = async (
  env: PeopleEnv,
  accountId: string,
  id: string | null,
  input: typeof PersonDraft.Type,
  defer: (work: Promise<unknown>) => void,
  mailProfile: boolean,
  scope?: ContactWriteScope,
) => {
  const isOwner = accountId === ownerId;
  const managed = isOwner ? await managedPersonAddresses(env.DB) : [];
  const current = id
    ? await (mailProfile
        ? readMailProfile(env.DB, managed)
        : readContact(env.DB, accountId, id, scope))
    : null;
  if (id && current?.id !== id) return { status: "missing" } as const;
  if (input.revision !== current?.revision) return { status: "stale" } as const;
  const addresses = [...new Set(input.addresses?.map(normalizePersonEmail))];
  const kind = input.kind ?? current?.kind ?? "person";
  if (
    !isOwner &&
    (kind === "company" ||
      current?.kind === "company" ||
      input.noiseChanges?.length)
  )
    return { status: "denied" } as const;
  const domains =
    kind === "company"
      ? [
          ...new Set(
            (input.domains ?? current?.domains ?? []).map(
              normalizeCompanyDomain,
            ),
          ),
        ]
      : [];
  if (
    (current?.self && kind !== "person") ||
    (kind === "person" && input.domains?.length)
  )
    return { status: "kind" } as const;
  if (kind === "company" && !input.name.trim())
    return { status: "name" } as const;
  if (kind === "company" && addresses.length)
    return { status: "company-address" } as const;
  if (!current?.self && addresses.some((email) => managed.includes(email)))
    return { status: "conflict" } as const;
  if (
    kind === "person" &&
    (!input.addresses || (!current?.self && addresses.length === 0))
  )
    return { status: "address" } as const;

  const noiseChanges = (input.noiseChanges ?? []).map(({ address, noise }) => ({
    address: normalizePersonEmail(address),
    noise,
  }));
  if (
    noiseChanges.some(
      ({ address }) =>
        !addresses.includes(address) || managed.includes(address),
    ) ||
    new Set(noiseChanges.map(({ address }) => address)).size !==
      noiseChanges.length
  )
    return { status: "noise-address" } as const;
  const mailbox = noiseChanges.length
    ? mailDatabase(env.DB, defaultMailboxId)
    : null;
  if (mailbox) await ensureDefaultMailbox(env.DB, env.INBOX_EMAIL_FROM);

  const personId = current?.id ?? crypto.randomUUID();
  try {
    const result = await saveWithPhoto(
      env,
      personId,
      current?.photo ?? null,
      input.photo,
      async (photo) => {
        const avatarStyle =
          kind === "company" && photo
            ? (input.avatarStyle ??
              (input.photo === undefined ? current?.avatarStyle : undefined) ??
              null)
            : null;
        const saved = await writeProfileWithVersion(
          env.DB,
          accountId,
          personId,
          current?.revision,
          input.name,
          addresses,
          photo,
          kind,
          domains,
          mailbox
            ? {
                mailboxId: mailbox.mailboxId,
                on: noiseChanges
                  .filter(({ noise }) => noise)
                  .map(({ address }) => address),
                off: noiseChanges
                  .filter(({ noise }) => !noise)
                  .map(({ address }) => address),
              }
            : undefined,
          avatarStyle,
          mailProfile,
          scope,
        );
        return saved ? { ...saved, photo, avatarStyle } : null;
      },
      defer,
      accountId,
    );
    if (result.status !== "ok") return result;
    const { revision, version, photo, avatarStyle } = result.saved;
    const managedAddresses = current?.self ? managed : [];
    return {
      status: "ok",
      version,
      profile: {
        id: personId,
        name: input.name,
        ...(kind === "company"
          ? {
              kind,
              domains,
              ...(avatarStyle ? { avatarStyle } : {}),
              iconDomain: domains[0] ?? null,
            }
          : {}),
        photo,
        revision,
        self: current?.self ?? false,
        addresses: addresses
          .filter((email) => !managedAddresses.includes(email))
          .sort(),
        managedAddresses,
      },
    } as const;
  } catch (error) {
    if (isAssignmentConflict(error)) return { status: "conflict" } as const;
    throw error;
  }
};

export const peopleRoutes = (
  http: ReturnType<typeof authHttp>,
  env: PeopleEnv,
  defer: (work: Promise<unknown>) => void,
  notifyItemChange: NotifyItemChange,
) => {
  const managed = () => managedPersonAddresses(env.DB);
  const contactWriteAccess = Effect.gen(function* () {
    const actor = yield* requireWorkspaceActor;
    const access = yield* requestedItemAccess;
    if (access === undefined) return { accountId: actor.accountId };
    if (!access) return null;
    const grant = readableWorkspaceIndexes(actor, access.accessRevision);
    return {
      accountId: actor.accountId,
      scope: {
        sql: `SELECT w.id FROM (${grant.sql}) w
          JOIN private_contact_workspaces c ON c.workspace_id = w.id
          WHERE w.id = ? AND w.writable AND c.account_id = ?`,
        bindings: [...grant.bindings, access.workspaceId, actor.accountId],
      },
    };
  });
  const notifyContactChange = (accountId: string, id?: string) => {
    if (accountId === ownerId)
      defer(
        notifyInbox({ ...env, DB: mailDatabase(env.DB, defaultMailboxId) }),
      );
    if (id)
      defer(
        env.DB.prepare(
          `SELECT w.workspace_id AS workspaceId, r.revision AS accessRevision
           FROM private_contact_workspaces w
           JOIN workspace_item_readers r USING (workspace_id, account_id)
           JOIN item_changes c USING (account_id)
           WHERE w.account_id = ? AND c.resource = 'kind' AND c.id = ?
             AND c.second_id = 'contact'`,
        )
          .bind(accountId, id)
          .first<{ workspaceId: string; accessRevision: string }>()
          .then(
            (
              source: { workspaceId: string; accessRevision: string } | null,
            ) => {
              if (source)
                notifyItemChange(accountId, {
                  type: "items.workspace-changed",
                  ...source,
                });
            },
          )
          .catch(() =>
            console.warn("Could not notify the contact directory owner"),
          ),
      );
  };

  const save = (existing: boolean, mailProfile = false) =>
    Effect.gen(function* () {
      const access = mailProfile
        ? { accountId: yield* requireAccount, scope: undefined }
        : yield* contactWriteAccess;
      if (!access || (!existing && access.scope)) return yield* notFound();
      const { accountId, scope } = access;
      if (mailProfile && accountId !== ownerId)
        return yield* jsonError(403, "Access denied");
      return yield* http.protect(
        Effect.gen(function* () {
          const { id } = yield* HttpRouter.params;
          if (existing && !isId(id)) return yield* notFound();
          const body = yield* HttpServerRequest.schemaBodyJson(PersonDraft, {
            onExcessProperty: "error",
          }).pipe(
            Effect.provideService(
              HttpServerRequest.MaxBodySize,
              ByteSize.kibibytes(512),
            ),
            Effect.option,
          );
          if (body._tag === "None")
            return yield* jsonError(
              400,
              "Enter a valid contact name, email addresses, domains, and image.",
            );
          const result = yield* Effect.tryPromise(() =>
            savePerson(
              env,
              accountId,
              existing ? (id ?? null) : null,
              body.value,
              defer,
              mailProfile,
              scope,
            ),
          );
          switch (result.status) {
            case "ok":
              notifyContactChange(
                accountId,
                mailProfile ? undefined : result.profile.id,
              );
              return yield* HttpServerResponse.schemaJson(Person)(
                result.profile,
                {
                  status: existing ? 200 : 201,
                  headers: contactHeaders(result.version),
                },
              );
            case "missing":
              return yield* notFound();
            case "denied":
              return yield* jsonError(403, "Access denied");
            case "stale":
              return yield* staleProfile();
            case "conflict":
              return yield* jsonError(
                409,
                "An email address or domain is already linked to another contact.",
              );
            case "address":
              return yield* jsonError(400, "Add an email address.");
            case "company-address":
              return yield* jsonError(
                400,
                "Use website domains for companies and email addresses for people.",
              );
            case "noise-address":
              return yield* jsonError(
                400,
                "Choose Noise for an email address on this contact.",
              );
            case "kind":
              return yield* jsonError(
                400,
                "Your own profile must remain a person; domains belong to companies.",
              );
            case "name":
              return yield* jsonError(400, "Enter a company name.");
            case "photo":
              return yield* jsonError(400, "Choose a valid profile image.");
          }
        }),
      );
    }).pipe(Effect.catchTags(contactWriteErrors));

  const list = (forMail: boolean) =>
    Effect.gen(function* () {
      const accountId = yield* requireAccount;
      const includeSelf = forMail && accountId === ownerId;
      const query = yield* queryByEmail.pipe(Effect.option);
      if (query._tag === "None")
        return yield* jsonError(400, "Enter a valid email address.");
      const { email, kind } = query.value;
      if (email === undefined) {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const expected = request.headers[itemsAccountHeader];
        if (!forMail && expected !== undefined && expected !== accountId)
          return yield* routeErrors.AuthenticationRequired();
        const { people, version } = yield* Effect.tryPromise(async () => {
          if (!forMail && expected !== undefined)
            return listPeopleWithVersion(env.DB, accountId);
          const contacts = await listPeople(env.DB, accountId);
          if (includeSelf && kind !== "company") {
            const self = await readMailProfile(env.DB, await managed(), {
              create: true,
            });
            if (self) contacts.push(self);
          }
          return { people: contacts, version: null };
        });
        return yield* HttpServerResponse.schemaJson(PeopleList)(
          {
            people: kind
              ? people.filter((person) => (person.kind ?? "person") === kind)
              : people,
          },
          { headers: contactHeaders(version) },
        );
      }
      const person = yield* Effect.tryPromise(async () => {
        if (!includeSelf) return lookupContact(env.DB, accountId, email);
        const addresses = await managed();
        const [match] = await matchMailPeople(env.DB, [email], addresses);
        if (!match) return null;
        return match.person.self
          ? readMailProfile(env.DB, addresses)
          : readContact(env.DB, accountId, match.person.id);
      });
      return yield* HttpServerResponse.schemaJson(PersonLookup)(
        { person },
        { headers: privateHeaders },
      );
    }).pipe(Effect.catchTags(routeErrors));

  const findContact = Effect.gen(function* () {
    const accountId = yield* requireAccount;
    const { id } = yield* HttpRouter.params;
    if (!isId(id)) return null;
    return yield* Effect.tryPromise(() => readContact(env.DB, accountId, id));
  });

  return Layer.mergeAll(
    HttpRouter.add(
      "GET",
      selfProfilePath,
      Effect.gen(function* () {
        const auth = yield* AppAuth;
        const { subjectId } = yield* auth.requireSession;
        const profile = yield* Effect.tryPromise(() =>
          readSelfProfile(env.DB, subjectId),
        );
        return yield* HttpServerResponse.schemaJson(SelfProfile)(profile, {
          headers: privateHeaders,
        });
      }).pipe(Effect.catchTags(routeErrors)),
    ),
    HttpRouter.add(
      "PUT",
      selfProfilePath,
      Effect.gen(function* () {
        const auth = yield* AppAuth;
        const { subjectId } = yield* auth.requireSession;
        return yield* http.protect(
          Effect.gen(function* () {
            const body = yield* HttpServerRequest.schemaBodyJson(
              SelfProfileDraft,
              {
                onExcessProperty: "error",
              },
            ).pipe(
              Effect.provideService(
                HttpServerRequest.MaxBodySize,
                ByteSize.kibibytes(512),
              ),
              Effect.option,
            );
            if (body._tag === "None")
              return yield* jsonError(
                400,
                "Enter a valid display name and image.",
              );
            const input = body.value;
            const result = yield* Effect.tryPromise(async () => {
              const current = await readSelfProfile(env.DB, subjectId);
              if (input.revision !== current.revision)
                return { status: "stale" } as const;
              return saveWithPhoto(
                env,
                current.id,
                current.photo,
                input.photo,
                (photo) =>
                  writeSelfProfile(
                    env.DB,
                    subjectId,
                    input.revision,
                    input.name,
                    photo,
                  ),
                defer,
                subjectId,
              );
            });
            if (result.status === "stale") return yield* staleProfile();
            if (result.status === "photo")
              return yield* jsonError(400, "Choose a valid profile image.");
            notifyContactChange(subjectId);
            return yield* HttpServerResponse.schemaJson(SelfProfile)(
              result.saved,
              {
                headers: privateHeaders,
              },
            );
          }),
        );
      }).pipe(Effect.catchTags(writeErrors)),
    ),
    HttpRouter.add(
      "GET",
      selfProfilePhotoPath(":key"),
      Effect.gen(function* () {
        const auth = yield* AppAuth;
        const { subjectId } = yield* auth.requireSession;
        const { key } = yield* HttpRouter.params;
        if (!isId(key)) return yield* notFound();
        const current = yield* Effect.tryPromise(() =>
          readSelfPhotoKey(env.DB, subjectId),
        );
        return yield* profileImage(env, key, current);
      }).pipe(Effect.catchTags(routeErrors)),
    ),
    HttpRouter.add("GET", peopleApiPath, list(false)),
    HttpRouter.add("GET", mailPeopleApiPath, list(true)),
    HttpRouter.add("PUT", `${mailPeopleApiPath}/:id`, save(true, true)),
    HttpRouter.add(
      "GET",
      `${peopleApiPath}/:id`,
      Effect.gen(function* () {
        const person = yield* findContact;
        if (!person) return yield* notFound();
        return yield* HttpServerResponse.schemaJson(Person)(person, {
          headers: privateHeaders,
        });
      }).pipe(Effect.catchTags(routeErrors)),
    ),
    HttpRouter.add("POST", peopleApiPath, save(false)),
    HttpRouter.add("PUT", `${peopleApiPath}/:id`, save(true)),
    HttpRouter.add(
      "DELETE",
      `${peopleApiPath}/:id`,
      Effect.gen(function* () {
        const access = yield* contactWriteAccess;
        if (!access) return yield* notFound();
        const { accountId, scope } = access;
        return yield* http.protect(
          Effect.gen(function* () {
            const { id } = yield* HttpRouter.params;
            if (!isId(id)) return yield* notFound();
            const body = yield* HttpServerRequest.schemaBodyJson(
              DeleteContactInput,
              { onExcessProperty: "error" },
            ).pipe(
              Effect.provideService(
                HttpServerRequest.MaxBodySize,
                ByteSize.kibibytes(1),
              ),
              Effect.option,
            );
            if (body._tag === "None")
              return yield* jsonError(400, "Reopen the contact and try again.");
            const result = yield* Effect.tryPromise(() =>
              deleteContact(
                env.DB,
                accountId,
                id,
                body.value.revision,
                undefined,
                scope,
              ),
            );
            switch (result.status) {
              case "missing":
                return yield* notFound();
              case "stale":
                return yield* jsonError(
                  409,
                  "This contact has changed. Review it and try again.",
                );
              case "ok":
                notifyContactChange(accountId, id);
                return yield* HttpServerResponse.schemaJson(DeletedContact)(
                  { receipt: result.receipt },
                  { headers: contactHeaders(result.version) },
                );
            }
          }),
        );
      }).pipe(Effect.catchTags(contactWriteErrors)),
    ),
    HttpRouter.add(
      "POST",
      restoreContactPath(":receipt"),
      Effect.gen(function* () {
        const access = yield* contactWriteAccess;
        if (!access) return yield* notFound();
        const { accountId, scope } = access;
        return yield* http.protect(
          Effect.gen(function* () {
            const { receipt } = yield* HttpRouter.params;
            if (!isId(receipt)) return yield* notFound();
            const restored = yield* Effect.tryPromise(async () => {
              try {
                return await restoreContactWithVersion(
                  env.DB,
                  accountId,
                  receipt,
                  undefined,
                  scope,
                );
              } catch (error) {
                if (isAssignmentConflict(error)) return "conflict" as const;
                throw error;
              }
            });
            if (restored === "conflict")
              return yield* jsonError(
                409,
                "An email address or domain is already linked to another contact.",
              );
            if (!restored)
              return yield* jsonError(
                404,
                "This contact is no longer available to restore.",
              );
            notifyContactChange(accountId, restored.person.id);
            return yield* HttpServerResponse.schemaJson(Person)(
              restored.person,
              {
                headers: contactHeaders(restored.version),
              },
            );
          }),
        );
      }).pipe(Effect.catchTags(contactWriteErrors)),
    ),
    HttpRouter.add(
      "GET",
      `${peopleApiPath}/:id/photo/:key`,
      Effect.gen(function* () {
        const person = yield* findContact;
        const { key } = yield* HttpRouter.params;
        if (!person || !isId(key)) return yield* notFound();
        if (key === person.revision && person.photo)
          return yield* profileImage(env, person.photo, person.photo);
        return yield* profileImage(env, key, person.photo);
      }).pipe(Effect.catchTags(routeErrors)),
    ),
  );
};
