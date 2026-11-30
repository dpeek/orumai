import { expect, it } from "@effect/vitest";
import { Database } from "bun:sqlite";
import type { WorkerEnv } from "../../../../alchemy.run.ts";
import {
  peopleApiPath,
  personApiPath,
  personLookupPath,
  personPhotoPath,
  restoreContactPath,
  selfProfilePath,
  type Person,
} from "../people-contract.ts";
import { collectDeletedContacts } from "./people.ts";
import { email, password, setupWorker } from "./worker-test-fixture.ts";

it("shares private people profiles across aliases and keeps account addresses linked to the owner", async () => {
  using sqlite = new Database(":memory:");
  const mailbox = "mail@app.example.net";
  const photos = new Map<string, Uint8Array<ArrayBuffer>>();
  const { call, request, signIn, cookies, finishWork } = await setupWorker(sqlite, {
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
  });
  const session = cookies(await signIn(password));
  const lookup = async (address: string): Promise<Person | null> => {
    const response = await call(personLookupPath(address), undefined, session);
    expect(response.status).toBe(200);
    return (await response.json()).person;
  };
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

  expect((await call(selfProfilePath)).status).toBe(401);
  expect((await call(peopleApiPath)).status).toBe(401);
  expect((await call(personLookupPath(mailbox))).status).toBe(401);
  const list = async () => {
    const response = await call(peopleApiPath, undefined, session);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return (await response.json()).people as Person[];
  };
  const [self] = await list();
  if (!self)
    throw new Error("The directory did not include the account profile");
  expect(await list()).toEqual([self]);
  expect(
    await (await call(selfProfilePath, undefined, session)).json(),
  ).toEqual(self);
  expect(self).toMatchObject({
    self: true,
    addresses: [],
    managedAddresses: [mailbox],
  });
  expect(await lookup(mailbox.toUpperCase())).toEqual(self);
  expect(await lookup(email)).toBeNull();

  sqlite
    .query("UPDATE oneapp_auth_identifiers SET verified_at = ? WHERE value = ?")
    .run(Date.now(), email);
  expect(await lookup(email)).toMatchObject({
    id: self.id,
    managedAddresses: [mailbox, email],
  });
  expect(
    (await call(peopleApiPath, { name: "", addresses: [mailbox] }, session))
      .status,
  ).toBe(409);
  const updatedSelf = await save(self, {
    name: "Owner",
    addresses: ["ALIAS@example.net"],
  });
  expect(updatedSelf.status).toBe(200);
  expect(await lookup("alias@example.net")).toMatchObject({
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
  const directory = await list();
  expect(directory).toHaveLength(2);
  expect(directory).toEqual(
    expect.arrayContaining([
      person,
      {
        ...(await updatedSelf.json()),
        managedAddresses: [mailbox, email],
      },
    ]),
  );
  expect(
    (await call(`${peopleApiPath}?email=`, undefined, session)).status,
  ).toBe(400);
  const photoPath = personPhotoPath(person.id, person.photo!);
  expect((await call(photoPath)).status).toBe(401);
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

it("deletes contacts immediately and restores their details with Undo", async () => {
  using sqlite = new Database(":memory:");
  const photos = new Set<string>();
  const { call, request, signIn, cookies, env } = await setupWorker(sqlite, {
    PROFILE_PHOTOS: {
      put: async (key: string) => photos.add(key),
      delete: async (key: string) => void photos.delete(key),
    } as unknown as WorkerEnv["PROFILE_PHOTOS"],
  });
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
  const [self] = await list();
  expect((await remove(self!)).status).toBe(403);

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
  expect(await list()).toEqual([self]);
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
  ).toBe(400);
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
