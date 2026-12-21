import { expect, it, vi } from "@effect/vitest";
import { Database } from "bun:sqlite";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import {
  redeemInvitationPath,
  usersPath,
} from "../account-invitation-contract.ts";
import {
  chatAuthorPhotoApi,
  chatFirstDirectMessageApi,
  chatMessagesApi,
} from "../chat-contract.ts";
import { teamApi } from "../teams-contract.ts";
import {
  mailPeopleApiPath,
  mailPersonLookupPath,
  mailProfileApiPath,
  peopleApiPath,
  personApiPath,
  personLookupPath,
  personPhotoPath,
  restoreContactPath,
  selfProfilePath,
  selfProfilePhotoPath,
  type Person,
  type SelfProfile,
} from "../people-contract.ts";
import {
  itemCursor,
  itemFormatOffer,
  itemReadHeaders,
  itemsAcceptFormatHeader,
  itemsAccessHeader,
  itemsAccountHeader,
  itemVersionOf,
  workspaceCatalogItemsFormat,
} from "../item-sync-contract.ts";
import { searchWorkspaceIndex } from "../item-query.ts";
import {
  compareSearchResults,
  searchApi,
  searchLimit,
  workspaceItemApi,
  workspaceRelationApi,
  workspaceSearchParams,
} from "../search-contract.ts";
import { tasksApi } from "../tasks-contract.ts";
import type { WorkspaceChange } from "../workspace-change-contract.ts";
import { collectDeletedContacts } from "./people.ts";
import { testD1Database } from "./d1-test-adapter.ts";
import { setItemRelation } from "./item-relations-store.ts";
import {
  listPeople,
  lookupContact,
  readMailProfile,
  restoreContact,
  searchPeople,
} from "./people-store.ts";
import {
  email,
  invitePilot,
  password,
  pilotPassword,
  screenPilotPasswords,
  setupWorker,
  workspaceActorFixture,
} from "./worker-test-fixture.ts";

it("migrates owner contacts, company domains, photos, profile aliases and Undo receipts in place", async () => {
  using sqlite = new Database(":memory:");
  const root = new URL("../../drizzle/", import.meta.url).pathname;
  const files = [...new Bun.Glob("*/migration.sql").scanSync(root)].sort();
  const upgrade = files.find((file) => file.includes("_private_contacts/"))!;
  for (const file of files.filter((file) => file < upgrade))
    sqlite.exec(await Bun.file(root + file).text());
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    INSERT INTO accounts (id, active, security_revision) VALUES ('owner', 1, '1'), ('member', 1, '1');
    INSERT INTO people (id, account_id, name, kind, photo, avatar_style, revision) VALUES
      ('owner-profile', 'owner', 'Owner', 'person', 'owner-photo', NULL, '1'),
      ('member-profile', 'member', 'Member', 'person', 'member-photo', NULL, '2'),
      ('contact', NULL, 'Contact', 'person', 'contact-photo', NULL, '3'),
      ('company', NULL, 'Company', 'company', 'company-photo', 'fit', '4');
    INSERT INTO person_addresses (email, person_id) VALUES
      ('personal-alias@example.net', 'owner-profile'),
      ('member-alias@example.net', 'member-profile'),
      (' CONTACT@example.net ', 'contact'), ('work-alias@example.net', 'contact');
    INSERT INTO company_domains (domain, company_id, position) VALUES
      ('company.example', 'company', 0), ('other.example', 'company', 1);
    INSERT INTO contact_deletions (id, receipt, revision, name, kind, photo, addresses, domains, expires_at)
      VALUES ('deleted', 'receipt', '5', 'Deleted', 'person', 'saved-photo', '["deleted@example.net"]', '[]', 100);
  `);
  for (const file of files.filter((file) => file >= upgrade)) {
    const sql = await Bun.file(root + file).text();
    sqlite.transaction(() => sqlite.exec(sql))();
  }
  expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([]);
  const db = testD1Database(sqlite);
  expect(await listPeople(db, "owner")).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: "contact",
        photo: "contact-photo",
        addresses: ["contact@example.net", "work-alias@example.net"],
      }),
      expect.objectContaining({
        id: "company",
        photo: "company-photo",
        avatarStyle: "fit",
        domains: ["company.example", "other.example"],
      }),
    ]),
  );
  expect(await listPeople(db, "owner")).toHaveLength(2);
  expect(await listPeople(db, "member")).toEqual([]);
  expect(
    await searchPeople(db, "member", {
      query: "CONTACT@example.net",
      limit: 10,
      offset: 0,
    }),
  ).toEqual([]);
  expect(await readMailProfile(db, [])).toMatchObject({
    id: "owner-profile",
    photo: "owner-photo",
    addresses: ["personal-alias@example.net"],
  });
  expect(
    sqlite
      .query(
        "SELECT owner_account_id FROM person_addresses WHERE person_id = 'member-profile'",
      )
      .get(),
  ).toEqual({ owner_account_id: "member" });
  expect(await restoreContact(db, "member", "receipt", 50)).toBeNull();
  expect(await restoreContact(db, "owner", "receipt", 50)).toBe("deleted");
  expect(await lookupContact(db, "owner", "deleted@example.net")).toMatchObject(
    { photo: "saved-photo" },
  );
});

it("keeps owner aliases and managed addresses in Mail while preserving private contact aliases", async () => {
  using sqlite = new Database(":memory:");
  const mailbox = "mail@app.example.net";
  const photos = new Map<string, Uint8Array<ArrayBuffer>>();
  const { call, request, signIn, cookies, finishWork } = await setupWorker(
    sqlite,
    {
      receivingAddresses: [mailbox],
      PROFILE_PHOTOS: {
        put: async (key: string, bytes: Uint8Array<ArrayBuffer>) =>
          photos.set(key, bytes),
        get: async (key: string) => {
          const bytes = photos.get(key);
          return bytes ? { body: new Response(bytes).body } : null;
        },
        delete: async (key: string) => void photos.delete(key),
      } as unknown as WorkerEnv["PROFILE_PHOTOS"],
    },
  );
  const session = cookies(await signIn(password));
  const lookup = async (
    address: string,
    path = personLookupPath,
  ): Promise<Person | null> => {
    const response = await call(path(address), undefined, session);
    expect(response.status).toBe(200);
    return (await response.json()).person;
  };
  const save = (profile: Person, draft: object, path = personApiPath) =>
    request(path(profile.id), {
      method: "PUT",
      headers: {
        cookie: session,
        origin: "https://oneapp.example",
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
      },
      body: JSON.stringify({ revision: profile.revision, ...draft }),
    });

  expect((await call(selfProfilePath)).status).toBe(401);
  expect((await call(peopleApiPath)).status).toBe(401);
  expect((await call(personLookupPath(mailbox))).status).toBe(401);
  const list = async () => {
    const response = await call(peopleApiPath, undefined, session);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return (await response.json()).people as Person[];
  };
  const mailLookup = (address: string) => lookup(address, mailPersonLookupPath);
  const [self] = (
    await (await call(mailPeopleApiPath, undefined, session)).json()
  ).people as Person[];
  if (!self) throw new Error("Mail did not include the account profile");
  expect(await list()).toEqual([]);
  expect(
    await (await call(selfProfilePath, undefined, session)).json(),
  ).toEqual({
    id: self.id,
    name: self.name,
    photo: self.photo,
    revision: self.revision,
  });
  expect(self).toMatchObject({
    self: true,
    addresses: [],
    managedAddresses: [mailbox],
  });
  expect(await mailLookup(mailbox.toUpperCase())).toEqual(self);
  expect(await mailLookup(email)).toBeNull();
  expect(await lookup(mailbox)).toBeNull();

  sqlite
    .query("UPDATE oneapp_auth_identifiers SET verified_at = ? WHERE value = ?")
    .run(Date.now(), email);
  expect(await mailLookup(email)).toMatchObject({
    id: self.id,
    managedAddresses: [mailbox, email],
  });
  expect(
    (await call(peopleApiPath, { name: "", addresses: [mailbox] }, session))
      .status,
  ).toBe(409);
  const selfDraft = {
    name: "Owner",
    addresses: ["ALIAS@example.net"],
  };
  expect((await save(self, selfDraft)).status).toBe(404);
  expect((await call(personApiPath(self.id), undefined, session)).status).toBe(
    404,
  );
  const updatedSelf = await save(self, selfDraft, mailProfileApiPath);
  expect(updatedSelf.status).toBe(200);
  expect(await lookup("alias@example.net")).toBeNull();
  expect(await mailLookup("alias@example.net")).toMatchObject({
    id: self.id,
    name: "Owner",
    self: true,
  });

  const addresses = ["lena@example.net", "LENA@alt.example.net"] as const;
  const photo = new Uint8Array([0xff, 0xd8, 0xff, 0xff, 0xd9]);
  const create = await call(
    peopleApiPath,
    { name: "Lena", addresses, photo: photo.toBase64() },
    session,
  );
  expect(create.status).toBe(201);
  const person: Person = await create.json();
  expect(await lookup(addresses[1])).toEqual(person);
  expect(await list()).toEqual([person]);
  const renamedOwner = await request(selfProfilePath, {
    method: "PUT",
    headers: {
      cookie: session,
      origin: "https://oneapp.example",
      "content-type": "application/json",
      "x-effect-auth-csrf": "1",
    },
    body: JSON.stringify({
      name: "Owner profile",
      revision: (await updatedSelf.json()).revision,
    }),
  });
  expect(renamedOwner.status).toBe(200);
  expect(await mailLookup("alias@example.net")).toMatchObject({
    id: self.id,
    name: "Owner profile",
    addresses: ["alias@example.net"],
    managedAddresses: [mailbox, email],
  });
  expect(await list()).toEqual([person]);
  expect(
    (await call(`${peopleApiPath}?email=`, undefined, session)).status,
  ).toBe(400);
  const photoPath = personPhotoPath(person.id, person.photo!);
  const replicaPhoto = personPhotoPath(person.id, person.revision);
  expect((await call(photoPath)).status).toBe(401);
  expect((await call(replicaPhoto)).status).toBe(401);
  const observer = cookies(await signIn(password));
  expect(observer).not.toBe(session);
  const displayed = await call(replicaPhoto, undefined, observer);
  expect(displayed.headers.get("cache-control")).toBe("no-store");
  expect(new Uint8Array(await displayed.arrayBuffer())).toEqual(photo);
  const image = await call(photoPath, undefined, session);
  expect(image.headers.get("content-type")).toBe("image/jpeg");
  expect(image.headers.get("cache-control")).toBe("no-store");
  expect(new Uint8Array(await image.arrayBuffer())).toEqual(photo);

  expect(
    (await save(person, { name: "Changed", addresses: ["alias@example.net"] }))
      .status,
  ).toBe(409);
  expect(await lookup(addresses[0])).toEqual(person);
  expect(
    (await save(person, { name: person.name, addresses, photo: "YQ==" }))
      .status,
  ).toBe(400);
  expect(
    (await save(person, { name: person.name, addresses, photo: null })).status,
  ).toBe(200);
  expect((await save(person, { name: "Stale", addresses })).status).toBe(409);
  expect((await call(photoPath, undefined, session)).status).toBe(404);
  await finishWork();
  expect(photos.size).toBe(0);
});

it("lets invited accounts edit only their own identity and current photo", async () => {
  using sqlite = new Database(":memory:");
  const photos = new Map<string, Uint8Array<ArrayBuffer>>();
  const changes: { accountId: string; change: WorkspaceChange }[] = [];
  const fixture = await setupWorker(sqlite, {
    INBOX_UPDATES: {
      getByName: () => ({
        publish: async (change: WorkspaceChange, accountId: string) =>
          void changes.push({ accountId, change }),
      }),
    } as unknown as WorkerEnv["INBOX_UPDATES"],
    PROFILE_PHOTOS: {
      put: async (key: string, bytes: Uint8Array<ArrayBuffer>) =>
        photos.set(key, bytes),
      get: async (key: string) => {
        const bytes = photos.get(key);
        return bytes ? { body: new Response(bytes).body } : null;
      },
      delete: async (key: string) => void photos.delete(key),
    } as unknown as WorkerEnv["PROFILE_PHOTOS"],
  });
  const { call, request, signIn, cookies, finishWork, origin } = fixture;
  const owner = cookies(await signIn(password));
  const invite = async (address: string) => {
    const invitation = await invitePilot(
      { ...fixture, session: owner },
      address,
    );
    screenPilotPasswords();
    try {
      expect(
        (
          await call(redeemInvitationPath, {
            secret: invitation.secret,
            newPassword: pilotPassword,
          })
        ).status,
      ).toBe(204);
    } finally {
      vi.unstubAllGlobals();
    }
    const response = await signIn(pilotPassword, address);
    expect(response.ok).toBe(true);
    return { id: invitation.accountId, cookie: cookies(response) };
  };
  const first = await invite("first-profile@example.net");
  const second = await invite("second-profile@example.net");
  const read = async (cookie: string): Promise<SelfProfile> => {
    const response = await call(selfProfilePath, undefined, cookie);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return response.json();
  };
  const save = (
    cookie: string,
    body: object,
    path = selfProfilePath,
    csrf = true,
  ) =>
    request(path, {
      method: "PUT",
      headers: {
        cookie,
        origin,
        "content-type": "application/json",
        ...(csrf ? { "x-effect-auth-csrf": "1" } : {}),
      },
      body: JSON.stringify(body),
    });
  const photo = (cookie: string, key: string) =>
    call(selfProfilePhotoPath(key), undefined, cookie);
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xff, 0xd9]);

  const original = {
    id: crypto.randomUUID(),
    name: "Existing name",
    photo: crypto.randomUUID(),
    revision: crypto.randomUUID(),
  };
  const alias = "existing-alias@example.net";
  photos.set(original.photo, jpeg);
  sqlite.run(
    "INSERT INTO people (id, account_id, name, photo, revision) VALUES (?, ?, ?, ?, ?)",
    [original.id, second.id, original.name, original.photo, original.revision],
  );
  sqlite.run(
    "INSERT INTO person_addresses (email, person_id, owner_account_id) VALUES (?, ?, ?)",
    [alias, original.id, second.id],
  );
  expect(await read(second.cookie)).toEqual(original);

  const [fresh, concurrent] = await Promise.all([
    read(first.cookie),
    read(first.cookie),
  ]);
  expect(concurrent).toEqual(fresh);
  expect(fresh).toEqual({
    id: expect.any(String),
    name: "",
    photo: null,
    revision: expect.any(String),
  });
  expect(
    sqlite.query("SELECT id FROM people WHERE account_id = ?").all(first.id),
  ).toEqual([{ id: fresh.id }]);
  const ownerProfile = await read(owner);
  expect(new Set([ownerProfile.id, fresh.id, original.id]).size).toBe(3);

  const draft = {
    name: "  First Member  ",
    photo: jpeg.toBase64(),
    revision: fresh.revision,
  };
  expect((await save("", draft)).status).toBe(401);
  expect((await save(first.cookie, draft, selfProfilePath, false)).status).toBe(
    403,
  );
  for (const fields of [
    { id: original.id },
    { accountId: second.id },
    { addresses: [alias] },
    { kind: "company" },
  ]) {
    expect((await save(first.cookie, { ...draft, ...fields })).status).toBe(
      400,
    );
  }
  expect(
    (await save(first.cookie, { ...draft, revision: original.revision }))
      .status,
  ).toBe(409);
  expect(
    (await save(first.cookie, draft, personApiPath(original.id))).status,
  ).toBe(404);
  expect(
    await (await call(peopleApiPath, undefined, first.cookie)).json(),
  ).toEqual({ people: [] });
  expect(
    (
      await call(
        personPhotoPath(original.id, original.photo),
        undefined,
        first.cookie,
      )
    ).status,
  ).toBe(404);
  expect((await photo(first.cookie, original.photo)).status).toBe(404);
  expect((await photo("", original.photo)).status).toBe(401);
  expect((await save(first.cookie, { ...draft, photo: "YQ==" })).status).toBe(
    400,
  );

  const saved = await save(first.cookie, draft);
  expect(saved.status).toBe(200);
  const profile: SelfProfile = await saved.json();
  expect(profile).toEqual({
    ...fresh,
    name: "First Member",
    photo: expect.any(String),
    revision: expect.any(String),
  });
  expect(profile.revision).not.toBe(fresh.revision);
  expect(await read(first.cookie)).toEqual(profile);
  expect(await read(second.cookie)).toEqual(original);
  expect(await read(owner)).toEqual(ownerProfile);
  for (const cookie of [owner, first.cookie, second.cookie]) {
    expect(await (await call(peopleApiPath, undefined, cookie)).json()).toEqual(
      { people: [] },
    );
    expect(
      (await call(personApiPath(profile.id), undefined, cookie)).status,
    ).toBe(404);
    expect(
      await (await call(personLookupPath(alias), undefined, cookie)).json(),
    ).toEqual({ person: null });
  }
  const image = await photo(first.cookie, profile.photo!);
  expect(image.status).toBe(200);
  expect(image.headers.get("content-type")).toBe("image/jpeg");
  expect(image.headers.get("cache-control")).toBe("no-store");
  expect(new Uint8Array(await image.arrayBuffer())).toEqual(jpeg);
  expect((await photo(second.cookie, profile.photo!)).status).toBe(404);
  const team = crypto.randomUUID();
  sqlite.run("INSERT INTO teams (id, name, owner_id) VALUES (?, 'Team', ?)", [
    team,
    second.id,
  ]);
  sqlite.run("INSERT INTO team_memberships VALUES (?, ?, ?, 1)", [
    team,
    first.id,
    crypto.randomUUID(),
  ]);
  expect(
    await (await call(teamApi(team), undefined, second.cookie)).json(),
  ).toMatchObject({
    members: expect.arrayContaining([
      {
        accountId: first.id,
        email: "first-profile@example.net",
        role: "member",
      },
    ]),
  });
  const conversation = await call(
    chatFirstDirectMessageApi,
    {
      recipientId: second.id,
      email: "second-profile@example.net",
      requestId: crypto.randomUUID(),
      body: "From the updated account profile",
    },
    first.cookie,
  );
  expect(conversation.status).toBe(201);
  const { id: chatId } = await conversation.json();
  expect(
    await (
      await call(chatMessagesApi(chatId), undefined, second.cookie)
    ).json(),
  ).toMatchObject({
    messages: [{ authorName: profile.name, authorPhoto: profile.photo }],
  });
  expect(
    (
      await call(
        chatAuthorPhotoApi(chatId, first.id, profile.photo!),
        undefined,
        second.cookie,
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await call(
        chatAuthorPhotoApi(chatId, first.id, profile.photo!),
        undefined,
        owner,
      )
    ).status,
  ).toBe(404);
  const users = await call(usersPath, undefined, owner);
  expect(await users.json()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: first.id,
        profile: {
          id: profile.id,
          name: profile.name,
          photo: profile.photo,
          self: false,
        },
      }),
    ]),
  );

  expect((await save(first.cookie, draft)).status).toBe(409);
  const replacement = await save(first.cookie, {
    ...draft,
    revision: profile.revision,
  });
  expect(replacement.status).toBe(200);
  const replaced: SelfProfile = await replacement.json();
  expect(replaced.photo).not.toBe(profile.photo);
  expect((await photo(first.cookie, profile.photo!)).status).toBe(404);
  expect((await photo(first.cookie, replaced.photo!)).status).toBe(200);
  const removed = await save(first.cookie, {
    name: replaced.name,
    revision: replaced.revision,
    photo: null,
  });
  expect(removed.status).toBe(200);
  expect(await read(first.cookie)).toMatchObject({
    name: profile.name,
    photo: null,
  });
  expect((await photo(first.cookie, replaced.photo!)).status).toBe(404);

  const renamed = await save(second.cookie, {
    name: "Second Member",
    revision: original.revision,
  });
  expect(renamed.status).toBe(200);
  expect(await read(second.cookie)).toMatchObject({
    id: original.id,
    name: "Second Member",
    photo: original.photo,
  });
  expect(
    sqlite
      .query("SELECT email FROM person_addresses WHERE person_id = ?")
      .all(original.id),
  ).toEqual([{ email: alias }]);

  // A saved address can also belong to a teammate's identity profile.
  const address = "second-profile@example.net";
  const draftContact = {
    name: "First address book",
    addresses: [address.toUpperCase()],
    photo: jpeg.toBase64(),
  };
  const created = await call(peopleApiPath, draftContact, first.cookie);
  expect(created.status).toBe(201);
  const contact: Person = await created.json();
  const initial = sqlite
    .query<{ workspace_id: string }, [string]>(
      "SELECT workspace_id FROM account_initial_workspaces WHERE account_id = ?",
    )
    .get(first.id)!.workspace_id;
  const itemPath = workspaceItemApi(initial, contact.id);
  const current = (path: string, cookie: string) =>
    request(path, { headers: { cookie, ...itemReadHeaders } });
  expect(await (await current(itemPath, first.cookie)).json()).toMatchObject({
    initial: true,
    item: {
      id: contact.id,
      kind: "contact",
      workspaceId: initial,
      title: contact.name,
    },
  });
  expect((await current(itemPath, owner)).status).toBe(404);
  expect((await current(itemPath, second.cookie)).status).toBe(404);
  expect((await call(itemPath, undefined, first.cookie)).status).toBe(404);
  const search =
    searchApi +
    "?" +
    workspaceSearchParams({
      type: "all",
      query: "First address book",
      tagIds: [],
    });
  expect(await (await current(search, first.cookie)).json()).toMatchObject({
    results: [{ id: contact.id, kind: "contact" }],
  });
  const scopedSearch =
    searchApi +
    "?" +
    workspaceSearchParams({
      type: "all",
      query: "First address book",
      tagIds: [],
      workspaceIds: [initial],
    });
  expect(
    await (
      await request(scopedSearch, {
        headers: {
          cookie: first.cookie,
          [itemsAcceptFormatHeader]: itemFormatOffer(
            workspaceCatalogItemsFormat,
          ),
        },
      })
    ).json(),
  ).toMatchObject({
    results: [{ id: contact.id, kind: "contact", workspaceId: initial }],
  });
  expect(
    await (await call(search, undefined, first.cookie)).json(),
  ).toMatchObject({
    results: [],
  });
  expect(await (await current(search, second.cookie)).json()).toMatchObject({
    results: [],
  });
  expect(contact.addresses).toEqual([address]);
  expect((await call(peopleApiPath, draftContact, first.cookie)).status).toBe(
    409,
  );
  const other = await call(
    peopleApiPath,
    { name: "Second address book", addresses: [address] },
    second.cookie,
  );
  expect(other.status).toBe(201);
  const otherContact: Person = await other.json();
  expect(otherContact.id).not.toBe(contact.id);
  const fallback = (cookie: string, accountId: string) =>
    request(peopleApiPath, {
      headers: { cookie, [itemsAccountHeader]: accountId },
    });
  const directory = await fallback(first.cookie, first.id);
  expect(await directory.json()).toEqual({ people: [contact] });
  expect(itemVersionOf(directory)).toBeGreaterThanOrEqual(
    itemVersionOf(created)!,
  );
  expect((await fallback(second.cookie, first.id)).status).toBe(401);
  expect(await (await fallback(second.cookie, second.id)).json()).toEqual({
    people: [otherContact],
  });
  const detail = (id: string, cookie: string) =>
    call(personApiPath(id), undefined, cookie);
  const lookup = async (cookie: string) =>
    (await (await call(personLookupPath(address), undefined, cookie)).json())
      .person;
  expect(await lookup(first.cookie)).toEqual(contact);
  expect(await lookup(second.cookie)).toEqual(otherContact);
  expect(await lookup(owner)).toBeNull();
  for (const cookie of [second.cookie, owner]) {
    expect((await detail(contact.id, cookie)).status).toBe(404);
    expect(
      (
        await call(
          personPhotoPath(contact.id, contact.photo!),
          undefined,
          cookie,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await save(
          cookie,
          { ...draftContact, revision: contact.revision },
          personApiPath(contact.id),
        )
      ).status,
    ).toBe(404);
  }
  expect((await detail(contact.id, first.cookie)).status).toBe(200);
  expect(
    (
      await call(
        personPhotoPath(contact.id, contact.photo!),
        undefined,
        first.cookie,
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await call(
        peopleApiPath,
        { name: "Company", kind: "company" },
        first.cookie,
      )
    ).status,
  ).toBe(403);
  expect(
    (
      await save(
        first.cookie,
        {
          name: contact.name,
          addresses: [address],
          revision: contact.revision,
          noiseChanges: [{ address, noise: true }],
        },
        personApiPath(contact.id),
      )
    ).status,
  ).toBe(403);
  const edited = await save(
    first.cookie,
    {
      name: "First edited",
      addresses: [address],
      revision: contact.revision,
    },
    personApiPath(contact.id),
  );
  expect(edited.status).toBe(200);
  const editedContact: Person = await edited.json();
  const remove = (cookie: string) =>
    request(personApiPath(contact.id), {
      method: "DELETE",
      headers: {
        cookie,
        origin,
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
      },
      body: JSON.stringify({ revision: editedContact.revision }),
    });
  expect((await remove(second.cookie)).status).toBe(404);
  const deleted = await remove(first.cookie);
  expect(deleted.status).toBe(200);
  const undo = restoreContactPath((await deleted.json()).receipt);
  const restore = (cookie: string) => call(undo, {}, cookie);
  expect(await lookup(first.cookie)).toBeNull();
  expect((await restore(second.cookie)).status).toBe(404);
  expect((await restore(owner)).status).toBe(404);
  expect((await restore(first.cookie)).status).toBe(200);
  expect(await lookup(first.cookie)).toEqual({
    ...editedContact,
    revision: expect.any(String),
  });
  expect(await lookup(second.cookie)).toEqual(otherContact);

  await finishWork();
  expect([...photos.keys()]).toEqual([original.photo, contact.photo]);
  expect(
    changes.filter(
      ({ change }) =>
        typeof change === "object" &&
        "type" in change &&
        change.type === "items.workspace-changed",
    ),
  ).toEqual(
    expect.arrayContaining([
      {
        accountId: first.id,
        change: {
          type: "items.workspace-changed",
          workspaceId: initial,
          accessRevision: expect.any(String),
        },
      },
      {
        accountId: second.id,
        change: {
          type: "items.workspace-changed",
          workspaceId: expect.any(String),
          accessRevision: expect.any(String),
        },
      },
    ]),
  );
  expect(
    changes
      .filter(
        ({ change }) =>
          typeof change === "object" &&
          "workspaceId" in change &&
          change.workspaceId === initial,
      )
      .every(({ accountId }) => accountId === first.id),
  ).toBe(true);
});

it("deletes contacts immediately and restores their details with Undo", async () => {
  using sqlite = new Database(":memory:");
  const photos = new Set<string>();
  const publish = vi.fn(async () => undefined);
  const { call, request, signIn, cookies, env, finishWork } = await setupWorker(
    sqlite,
    {
      INBOX_UPDATES: {
        getByName: () => ({ publish }),
      } as unknown as WorkerEnv["INBOX_UPDATES"],
      PROFILE_PHOTOS: {
        put: async (key: string) => photos.add(key),
        delete: async (key: string) => void photos.delete(key),
      } as unknown as WorkerEnv["PROFILE_PHOTOS"],
    },
  );
  const session = cookies(await signIn(password));
  const write = (
    path: string,
    method: "DELETE" | "POST",
    options: { body?: object; signedIn?: boolean; csrf?: boolean } = {},
  ) =>
    request(path, {
      method,
      headers: {
        origin: env.APP_ORIGIN,
        ...(options.signedIn !== false ? { cookie: session } : {}),
        ...(options.csrf !== false ? { "x-effect-auth-csrf": "1" } : {}),
        ...(options.body ? { "content-type": "application/json" } : {}),
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
    });
  const remove = (person: Person) =>
    write(personApiPath(person.id), "DELETE", {
      body: { revision: person.revision },
    });
  const list = async (): Promise<Person[]> =>
    (await (await call(peopleApiPath, undefined, session)).json()).people;
  const lookup = async (address: string): Promise<Person | null> =>
    (await (await call(personLookupPath(address), undefined, session)).json())
      .person;
  const self: Person = await (
    await call(selfProfilePath, undefined, session)
  ).json();
  expect((await remove(self)).status).toBe(404);

  const domains = ["example.com.au", "example.com"];
  const address = "support@example.net";
  const create = await call(
    peopleApiPath,
    {
      name: "Example Co",
      kind: "company",
      domains,
      avatarStyle: "website",
      photo: new Uint8Array([0xff, 0xd8, 0xff, 0xff, 0xd9]).toBase64(),
    },
    session,
  );
  expect(create.status).toBe(201);
  const company: Person = await create.json();
  await finishWork();
  expect(publish).toHaveBeenCalledWith(
    expect.objectContaining({ type: "items.workspace-changed" }),
    "owner",
  );
  const body = { revision: company.revision };
  expect(
    (
      await write(personApiPath(company.id), "DELETE", {
        body,
        signedIn: false,
      })
    ).status,
  ).toBe(401);
  expect(
    (await write(personApiPath(company.id), "DELETE", { body, csrf: false }))
      .status,
  ).toBe(403);
  expect(
    (await remove({ ...company, revision: crypto.randomUUID() })).status,
  ).toBe(409);

  const deleted = await remove(company);
  expect(deleted.status).toBe(200);
  const { receipt } = await deleted.json();
  // A pre-upgrade undo receipt may still contain a company address.
  sqlite.run("UPDATE contact_deletions SET addresses = ? WHERE receipt = ?", [
    JSON.stringify([address]),
    receipt,
  ]);
  const restore = restoreContactPath(receipt);
  expect(await (await remove(company)).json()).toEqual({ receipt });
  expect(await list()).toEqual([]);
  expect(await lookup(address)).toBeNull();
  expect(await lookup("orders@mailer.example.com.au")).toBeNull();
  expect(photos.has(company.photo!)).toBe(true);
  expect(
    (
      await call(
        personPhotoPath(company.id, company.photo!),
        undefined,
        session,
      )
    ).status,
  ).toBe(404);
  expect((await write(restore, "POST", { signedIn: false })).status).toBe(401);
  expect((await write(restore, "POST", { csrf: false })).status).toBe(403);

  const replacement = await call(
    peopleApiPath,
    {
      kind: "company",
      name: "Replacement",
      domains: [domains[1]],
      addresses: [],
    },
    session,
  );
  expect(replacement.status).toBe(201);
  const replacementPerson: Person = await replacement.json();
  expect((await write(restore, "POST")).status).toBe(409);
  expect((await list()).map(({ id }) => id)).not.toContain(company.id);
  expect(await lookup(address)).toBeNull();
  expect((await remove(replacementPerson)).status).toBe(200);
  const addressOwner = await call(
    peopleApiPath,
    { name: "Support", addresses: [address] },
    session,
  );
  expect(addressOwner.status).toBe(201);

  const restored = await write(restore, "POST");
  expect(restored.status).toBe(200);
  const person: Person = await restored.json();
  expect(person).toEqual({ ...company, revision: expect.any(String) });
  expect(person.revision).not.toBe(company.revision);
  expect(await lookup(address)).toEqual(await addressOwner.json());
  expect(await lookup("orders@mailer.example.com.au")).toEqual(person);
  expect(await lookup("orders@example.com")).toEqual(person);
  expect((await remove(company)).status).toBe(409);

  const deletedAgain = await remove(person);
  expect(deletedAgain.status).toBe(200);
  const second = restoreContactPath((await deletedAgain.json()).receipt);
  expect((await write(restore, "POST")).status).toBe(404);
  sqlite.query("UPDATE contact_deletions SET expires_at = 0").run();
  expect((await write(second, "POST")).status).toBe(404);
  await collectDeletedContacts(env);
  expect(photos.size).toBe(0);
  expect(sqlite.query("SELECT id FROM contact_deletions").all()).toEqual([]);
});

it("opens and mutates a Search contact only in its private workspace grant", async () => {
  using sqlite = new Database(":memory:");
  const fixture = await setupWorker(sqlite);
  const { call, cookies, signIn, request, origin, finishWork, env } = fixture;
  const cookie = cookies(await signIn(password));
  const { workspaceId, accessRevision } = sqlite
    .query<
      {
        workspaceId: string;
        accessRevision: string;
      },
      []
    >(
      `SELECT w.workspace_id AS workspaceId, r.revision AS accessRevision
    FROM account_initial_workspaces w JOIN workspace_item_readers r USING (workspace_id, account_id)
    WHERE w.account_id = 'owner'`,
    )
    .get()!;
  const other = crypto.randomUUID();
  sqlite.run(
    "INSERT INTO teams (id, owner_id, name) VALUES (?, 'owner', 'Other')",
    [other],
  );
  const otherRevision = sqlite
    .query<{ revision: string }, [string]>(
      "SELECT revision FROM workspace_item_readers WHERE workspace_id = ?",
    )
    .get(other)!.revision;
  const address = "nameless@example.net";
  const create = async (draft: object): Promise<Person> => {
    const response = await call(peopleApiPath, draft, cookie);
    expect(response.status).toBe(201);
    return response.json();
  };
  const person = await create({ name: "", addresses: [address] });
  const company = await create({
    name: "Fixture Company",
    kind: "company",
    domains: ["company.example.com"],
  });
  const task = { id: crypto.randomUUID(), title: "Company planning" };
  expect((await call(tasksApi, task, cookie)).status).toBe(201);
  sqlite.run("INSERT INTO workspace_links VALUES (?, ?, ?, 1)", [
    other,
    person.id,
    "https://example.net/",
  ]);
  const firstAccess = itemCursor({ workspaceId, accessRevision }, 0);
  const otherAccess = itemCursor(
    { workspaceId: other, accessRevision: otherRevision },
    0,
  );
  const read = (path: string, access?: string) =>
    request(path, {
      headers: {
        cookie,
        ...itemReadHeaders,
        ...(access ? { [itemsAccessHeader]: access } : {}),
      },
    });
  const path = workspaceItemApi(workspaceId, person.id);
  expect(await (await read(path, firstAccess)).json()).toMatchObject({
    item: { id: person.id, kind: "contact", title: address, workspaceId },
    contact: person,
  });
  expect(
    await (
      await read(workspaceItemApi(workspaceId, company.id), firstAccess)
    ).json(),
  ).toMatchObject({ contact: company });
  const duplicate = workspaceItemApi(other, person.id);
  const duplicateDetail = await (await read(duplicate, otherAccess)).json();
  expect(duplicateDetail).toMatchObject({
    item: { id: person.id, kind: "link", workspaceId: other },
  });
  expect(duplicateDetail).not.toHaveProperty("contact");
  expect((await read(path, otherAccess)).status).toBe(404);

  for (let n = 0; n < searchLimit; n++)
    sqlite.run(
      `INSERT INTO people (id, directory_owner_id, name, revision)
      VALUES (?, 'owner', ?, ?)`,
      [crypto.randomUUID(), `Paging contact ${n}`, crypto.randomUUID()],
    );
  const filters = {
    type: "contacts",
    tagIds: [],
    query: "",
    workspaceIds: [] as string[],
    sort: "title",
  } as const;
  const search = (
    offset = 0,
    selected: readonly string[] = [],
    type: "contacts" | "all" = "contacts",
  ) =>
    read(
      searchApi +
        "?" +
        workspaceSearchParams(
          { ...filters, type, workspaceIds: selected },
          offset,
        ),
    );
  const first = await (await search()).json();
  const second = await (await search(searchLimit)).json();
  expect(first).toMatchObject({
    total: searchLimit + 2,
    nextOffset: searchLimit,
    groups: [{ workspaceId, count: searchLimit + 2 }],
  });
  expect(second).toMatchObject({ nextOffset: null, total: searchLimit + 2 });
  const items = sqlite
    .query<
      {
        id: string;
        title: string;
        kind: "contact";
        updatedAt: number;
      },
      [string]
    >(
      `SELECT id, title, kind, updated_at AS updatedAt FROM workspace_items
    WHERE workspace_id = ? AND kind = 'contact'`,
    )
    .all(workspaceId);
  const local = searchWorkspaceIndex(
    { id: workspaceId, name: first.results[0].workspaceName, initial: true },
    {
      version: 1,
      relations: [],
      items: items.map((item) => ({ ...item, tagIds: [] })),
    },
    filters,
  );
  const remote = [...first.results, ...second.results];
  expect(remote).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: person.id,
        metadata: { kind: "contact", contactKind: "person", address },
      }),
      expect.objectContaining({
        id: company.id,
        metadata: {
          kind: "contact",
          contactKind: "company",
          address: "company.example.com",
        },
      }),
    ]),
  );
  expect(local?.toSorted(compareSearchResults("title"))).toEqual(
    remote.map(({ metadata: _metadata, ...summary }) => summary),
  );
  expect(await (await search(0, [other])).json()).toMatchObject({
    results: [],
    total: 0,
  });
  expect(await (await search(0, [other], "all")).json()).toMatchObject({
    results: [{ kind: "link", id: person.id }],
  });

  const write = (path: string, method: string, access: string, body?: object) =>
    request(path, {
      method,
      headers: {
        cookie,
        origin,
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
        [itemsAccountHeader]: "owner",
        [itemsAccessHeader]: access,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const relatedPath = (id: string, target: string) =>
    workspaceRelationApi(workspaceId, id, "related", target);
  const link = (id: string, target: string, method = "PUT") =>
    write(relatedPath(id, target), method, firstAccess);
  const related = async (id: string) =>
    (
      await (await read(workspaceItemApi(workspaceId, id), firstAccess)).json()
    ).related.map((row: { id: string }) => row.id);
  const revisions = () =>
    sqlite
      .query(
        "SELECT id, revision FROM workspace_items WHERE workspace_id = ? ORDER BY id",
      )
      .all(workspaceId);
  const before = revisions();
  expect(await related(person.id)).toEqual([]);
  const memberEmail = "related-member@example.net";
  const member = await invitePilot(
    { ...fixture, session: cookie },
    memberEmail,
  );
  screenPilotPasswords();
  try {
    expect(
      (
        await call(redeemInvitationPath, {
          secret: member.secret,
          newPassword: pilotPassword,
        })
      ).status,
    ).toBe(204);
  } finally {
    vi.unstubAllGlobals();
  }
  const memberCookie = cookies(await signIn(pilotPassword, memberEmail));
  const memberContact = await call(
    peopleApiPath,
    { name: "", addresses: [address] },
    memberCookie,
  );
  expect(memberContact.status).toBe(201);
  const matchingPerson: Person = await memberContact.json();
  expect(matchingPerson.id).not.toBe(person.id);
  expect(
    (
      await request(path, {
        headers: { cookie: memberCookie, ...itemReadHeaders },
      })
    ).status,
  ).toBe(404);
  expect((await link(person.id, matchingPerson.id)).status).toBe(404);
  const profile: SelfProfile = await (
    await call(selfProfilePath, undefined, cookie)
  ).json();
  expect((await link(person.id, profile.id)).status).toBe(404);
  const pickerParams = workspaceSearchParams({
    query: "Company",
    type: "items",
    tagIds: [],
    workspaceIds: [workspaceId],
  });
  pickerParams.set("linkFrom", person.id);
  expect(
    await (await read(`${searchApi}?${pickerParams}`, firstAccess)).json(),
  ).toMatchObject({
    results: expect.arrayContaining([
      expect.objectContaining({ id: task.id }),
      expect.objectContaining({ id: company.id }),
    ]),
  });
  expect((await link(person.id, person.id)).status).toBe(400);
  expect((await link(person.id, crypto.randomUUID())).status).toBe(404);
  expect(
    (await write(`${path}/related/${other}/${person.id}`, "PUT", firstAccess))
      .status,
  ).toBe(400);
  expect(
    (await write(relatedPath(person.id, company.id), "PUT", otherAccess))
      .status,
  ).toBe(404);
  expect((await link(person.id, task.id)).status).toBe(204);
  expect((await link(task.id, person.id)).status).toBe(204);
  expect((await link(company.id, person.id)).status).toBe(204);
  expect(await related(task.id)).toEqual([person.id]);
  expect(await related(company.id)).toEqual([person.id]);
  expect(revisions()).toEqual(before);
  const filtered = async () =>
    (
      await (
        await read(
          `${searchApi}?${workspaceSearchParams({
            query: "",
            type: "items",
            tagIds: [],
            workspaceIds: [workspaceId],
            workspaceRelated: { workspaceId, id: person.id },
          })}`,
          firstAccess,
        )
      ).json()
    ).results.map((row: { id: string }) => row.id);
  expect(await filtered()).toEqual(
    expect.arrayContaining([task.id, company.id]),
  );
  expect((await link(task.id, person.id, "DELETE")).status).toBe(204);
  expect((await link(person.id, task.id, "DELETE")).status).toBe(204);
  expect(await related(task.id)).toEqual([]);
  expect((await link(task.id, person.id)).status).toBe(204);
  const edit = (access: string) =>
    write(personApiPath(person.id), "PUT", access, {
      name: "Renamed contact",
      kind: "company",
      domains: ["company.example.net"],
      revision: person.revision,
    });
  expect((await edit(otherAccess)).status).toBe(404);
  const saved = await edit(firstAccess);
  expect(saved.status).toBe(200);
  expect((await edit(firstAccess)).status).toBe(409);
  const { revision } = await saved.json();
  expect(await related(person.id)).toEqual(
    expect.arrayContaining([task.id, company.id]),
  );
  const removed = await write(personApiPath(person.id), "DELETE", firstAccess, {
    revision,
  });
  expect(removed.status).toBe(200);
  expect((await read(path, firstAccess)).status).toBe(404);
  expect(await related(task.id)).toEqual([]);
  expect(await related(company.id)).toEqual([]);
  expect(await filtered()).toEqual([]);
  expect((await link(task.id, person.id)).status).toBe(404);
  expect(await (await search()).json()).toMatchObject({
    total: searchLimit + 1,
  });
  const undo = restoreContactPath((await removed.json()).receipt);
  expect((await write(undo, "POST", otherAccess)).status).toBe(404);
  expect((await write(undo, "POST", firstAccess)).status).toBe(200);
  expect((await write(undo, "POST", firstAccess)).status).toBe(404);
  expect(await related(task.id)).toEqual([person.id]);
  expect(await related(company.id)).toEqual([person.id]);
  expect(await (await read(path, firstAccess)).json()).toMatchObject({
    contact: { name: "Renamed contact" },
  });
  sqlite.run(
    "UPDATE workspace_item_readers SET revision = ? WHERE workspace_id = ? AND account_id = 'owner'",
    ["0".repeat(32), workspaceId],
  );
  expect((await read(path, firstAccess)).status).toBe(404);
  expect((await edit(firstAccess)).status).toBe(404);
  expect((await link(task.id, person.id, "DELETE")).status).toBe(404);
  expect(
    await setItemRelation(
      env.DB,
      { workspaceId },
      task.id,
      person.id,
      false,
      workspaceActorFixture(sqlite, "owner"),
      accessRevision,
    ),
  ).toBeNull();
  expect(await (await read(duplicate, otherAccess)).json()).toEqual(
    duplicateDetail,
  );
  await finishWork();
});

it("accepts name-only companies and matches companies by configured domains", async () => {
  using sqlite = new Database(":memory:");
  const { call, request, signIn, cookies } = await setupWorker(sqlite);
  const session = cookies(await signIn(password));
  const create = (draft: object) => call(peopleApiPath, draft, session);
  const lookup = async (address: string) =>
    (await call(personLookupPath(address), undefined, session)).json();
  const save = (profile: Person, draft: object) =>
    request(personApiPath(profile.id), {
      method: "PUT",
      headers: {
        cookie: session,
        origin: "https://oneapp.example",
        "content-type": "application/json",
        "x-effect-auth-csrf": "1",
      },
      body: JSON.stringify({ revision: profile.revision, ...draft }),
    });
  const created = await create({
    kind: "company",
    name: "Acme",
    domains: ["ACME.COM.", "acme.com", "ACME.CO.UK"],
  });
  expect(created.status).toBe(201);
  const company: Person = await created.json();
  expect(company).toMatchObject({
    kind: "company",
    domains: ["acme.com", "acme.co.uk"],
    iconDomain: "acme.com",
    addresses: [],
  });
  expect(await lookup("accounts@acme.com")).toEqual({ person: company });
  expect(await lookup("press@news.acme.co.uk")).toEqual({ person: company });
  expect(await lookup("accounts@notacme.com")).toEqual({ person: null });
  const employeeResponse = await create({
    name: "Alice",
    addresses: ["alice@acme.com"],
  });
  expect(employeeResponse.status).toBe(201);
  const employee: Person = await employeeResponse.json();
  expect(await lookup("alice@acme.com")).toEqual({ person: employee });

  const assigned = await save(company, {
    kind: "company",
    name: company.name,
    addresses: ["ACCOUNTS@acme.com", "news@acme.co.uk"],
  });
  expect(assigned.status).toBe(400);
  expect(await lookup("accounts@acme.com")).toMatchObject({ person: company });
  expect(await lookup("new@acme.com")).toEqual({ person: company });
  expect(
    (
      await create({
        kind: "company",
        name: "Duplicate",
        domains: ["acme.com"],
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await create({
        kind: "company",
        name: "Address only",
        addresses: ["new@other.com"],
      })
    ).status,
  ).toBe(400);
  const nameOnly = await create({ kind: "company", name: "Name only" });
  expect(nameOnly.status).toBe(201);
  expect(await nameOnly.json()).toMatchObject({
    domains: [],
    addresses: [],
    iconDomain: null,
  });
  expect(
    (
      await create({
        kind: "company",
        name: "Invalid",
        addresses: [],
        domains: ["co.uk"],
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await create({
        kind: "company",
        name: "",
        addresses: [],
        domains: ["other.com"],
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await create({
        kind: "person",
        name: "Person",
        addresses: ["person@other.com"],
        domains: ["other.com"],
      })
    ).status,
  ).toBe(400);
  const self: Person = await (
    await call(selfProfilePath, undefined, session)
  ).json();
  expect(
    (
      await save(self, {
        kind: "company",
        name: "Owner",
        addresses: [],
        domains: ["other.com"],
      })
    ).status,
  ).toBe(404);
  const edited = await save(company, { name: "Acme renamed", domains: [] });
  expect(edited.status).toBe(200);
  const editedCompany: Person = await edited.json();
  expect(editedCompany).toMatchObject({
    name: "Acme renamed",
    domains: [],
    addresses: [],
  });
  expect(await lookup("new@acme.com")).toEqual({ person: null });
  expect((await save(company, { name: "Stale" })).status).toBe(409);

  const converted = await save(editedCompany, {
    kind: "person",
    name: "Acme contact",
    addresses: ["alias@acme.com"],
  });
  expect(converted.status).toBe(200);
  expect((await converted.json()).kind ?? "person").toBe("person");
  expect(await lookup("new@acme.com")).toEqual({ person: null });
  expect(
    (
      await create({
        kind: "company",
        name: "New Acme",
        addresses: [],
        domains: ["acme.com"],
      })
    ).status,
  ).toBe(201);
});
