import assert from "node:assert/strict";
import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { downloadBytes } from "./attachments.mjs";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const text = (bytes) => new TextDecoder().decode(bytes);
const at = async (page, hash) => {
  const url = new URL(page.url());
  url.hash = hash;
  await page.goto(url.href);
};

const folderId = "c1e726d2-cbcf-473d-a71a-eb4b57e24a08";
const folderName = "Synthetic import folder";
const fixture = {
  encrypted: false,
  folders: [{ id: folderId, name: folderName }],
  items: [
    {
      type: 1,
      name: "Imported fixture login",
      folderId,
      favorite: true,
      login: {
        username: "synthetic-user",
        password: "synthetic-import-login-password",
        totp: "JBSWY3DPEHPK3PXP",
        uris: [{ uri: "https://example.invalid/sign-in", match: 3 }],
      },
    },
    {
      type: 2,
      name: "Imported fixture note",
      folderId,
      notes: "Synthetic imported note.",
      secureNote: { type: 0 },
    },
    {
      type: 3,
      name: "Imported fixture card",
      folderId,
      card: {
        cardholderName: "Synthetic cardholder",
        number: "4111111111111111",
        brand: "Visa",
      },
    },
    {
      type: 4,
      name: "Imported fixture identity",
      identity: { firstName: "Sample", lastName: "Person" },
    },
  ],
};
const protectedPassword = "Only for this synthetic portable export";

const stockExport = async (client, password, format, filePassword) => {
  await at(client, "/export");
  await client.locator('select[formcontrolname="format"]').selectOption(format);
  if (format === "encrypted_json" && !filePassword)
    await client.getByText("Account restricted", { exact: true }).click();
  if (filePassword) {
    await client.getByText("Password protected", { exact: true }).click();
    await client.locator("#filePassword").fill(filePassword);
    await client.locator("#confirmFilePassword").fill(filePassword);
  }
  await button(client, "Export").click();
  const dialog = client.getByRole("dialog");
  await dialog.locator('input[type="password"]').fill(password);
  return text(
    await downloadBytes(client, () => button(dialog, "Continue").click()),
  );
};

const webExport = async (app, web, password, format, filePassword) => {
  await button(web, "Export").press("Enter");
  await web.getByLabel("File format").selectOption(format);
  if (filePassword) {
    await web.getByLabel("Export password", { exact: true }).fill(filePassword);
    await web
      .getByLabel("Confirm export password", { exact: true })
      .fill(filePassword);
  }
  await web.getByLabel("Vault master password", { exact: true }).fill(password);
  const bytes = await downloadBytes(app, () =>
    button(web, "Download export").press("Enter"),
  );
  await button(web, "Export").waitFor();
  return text(bytes);
};

const unlockWeb = async (web, password) => {
  const input = web.getByLabel("Vault master password", { exact: true });
  await input.fill(password);
  await input.press("Enter");
  await button(web, "Import").waitFor();
};

const importWeb = async (web, contents, filePassword) => {
  await button(web, "Import").press("Enter");
  await web.getByLabel("Bitwarden export file").setInputFiles({
    name: "fixture.json",
    mimeType: "application/json",
    buffer: Buffer.from(contents),
  });
  if (filePassword)
    await web.getByLabel("File password, if protected").fill(filePassword);
  await button(web, "Review import").press("Enter");
  await button(web, "Import items").press("Enter");
  await web
    .getByRole("status")
    .filter({ hasText: /^Imported /u })
    .waitFor();
};

const stockImport = async (first, client) => {
  // Pass through the stock import form so the harness verifies encrypt_list and
  // the actual personal import wrapper used by this release.
  await at(client, "/import");
  await client
    .locator('bit-select[formcontrolname="source"]')
    .getByRole("combobox")
    .click();
  await client.getByText("Bitwarden (json)", { exact: true }).click();
  await client
    .locator("#import_textarea_fileContents")
    .fill(JSON.stringify(fixture));
  const before = first.responses.length;
  await button(client, "Import").click();
  const result = await first.localResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/ciphers/import" &&
      response.request().method() === "POST" &&
      first.responses.indexOf(response) >= before,
  );
  assert.equal(
    result.status(),
    204,
    result.ok() ? undefined : (await result.json()).message,
  );
  await client.getByTestId("ok-button").click();
  const sent = result.request().postData();
  for (const value of [
    folderName,
    "synthetic-import-login-password",
    "Synthetic imported note.",
  ])
    assert.equal(sent.includes(value), false);
  const imported = JSON.parse(sent);
  assert.equal(imported.ciphers.length, fixture.items.length);
  assert.equal(imported.folderRelationships.length, 3);
  assert.match(imported.folders[0].name, /^2\./u);
  return imported;
};

export const checkTransfers = async ({
  app,
  web,
  first,
  second,
  client,
  secondClient,
  password,
  openItem,
  syncNow,
}) => {
  const imported = await stockImport(first, client);
  const synced = await syncNow(second, secondClient);
  const importedFolder = synced.folders.find(
    (folder) => folder.name === imported.folders[0].name,
  );
  assert.ok(importedFolder);
  assert.equal(
    synced.ciphers.filter((item) => item.folderId === importedFolder.id).length,
    3,
  );

  await button(web, "Lock vault now").press("Enter");
  await unlockWeb(web, password);
  await web
    .locator(".vault-row")
    .filter({ hasText: "Imported fixture note" })
    .press("Enter");
  await web.getByText("Synthetic imported note.", { exact: true }).waitFor();
  await web
    .locator(".vault-item-sections")
    .getByText(folderName, { exact: true })
    .waitFor();
  await button(web, "Back").press("Enter");

  await openItem(secondClient, "Imported fixture card");
  await button(secondClient, "Edit").click();
  await secondClient
    .locator('input[formcontrolname="name"]')
    .fill("Edited fixture card");
  await button(secondClient, "Save").click();
  const archivedNote = "Imported fixture note";
  await openItem(secondClient, archivedNote);
  await button(secondClient, "Archive").click();
  const beforeArchive = second.responses.length;
  await button(secondClient.getByRole("dialog"), "Archive").click();
  const archive = await second.localResponse(
    (response) =>
      response.request().method() === "PUT" &&
      new URL(response.url()).pathname.startsWith("/api/ciphers/") &&
      second.responses.indexOf(response) >= beforeArchive,
  );
  assert.ok(archive.ok());
  const archived = await syncNow(first, client);
  assert.ok(
    archived.ciphers.some(
      (item) => item.folderId === importedFolder.id && item.archivedDate,
    ),
  );

  await button(web, "Lock vault now").press("Enter");
  await unlockWeb(web, password);
  await button(web, "Archive").press("Enter");
  await web.locator(".vault-row").filter({ hasText: archivedNote }).waitFor();
  const selectionActions = web.getByRole("toolbar", {
    name: "Selected item actions",
  });
  await web.getByRole("checkbox", { name: `Select ${archivedNote}` }).check();
  await button(selectionActions, "Unarchive").press("Enter");
  await web.getByRole("status").filter({ hasText: "Items updated." }).waitFor();
  await button(web, "All items").press("Enter");

  const titles = ["Imported fixture login", "Edited fixture card"];
  for (const title of titles)
    await web.getByRole("checkbox", { name: `Select ${title}` }).check();
  await button(selectionActions, "Move…").press("Enter");
  await web
    .getByRole("menu", { name: "Move…", exact: true })
    .getByRole("menuitem", { name: "No folder", exact: true })
    .click();
  await web.getByRole("status").filter({ hasText: "Items moved." }).waitFor();
  for (const title of titles)
    await web.getByRole("checkbox", { name: `Select ${title}` }).check();
  await button(selectionActions, "Delete").press("Enter");
  await web.getByRole("status").filter({ hasText: "Items updated." }).waitFor();
  const trash = await syncNow(second, secondClient);
  const trashed = trash.ciphers.filter((item) => item.deletedDate != null);
  assert.equal(trashed.length, 2);
  await button(web, "Trash").press("Enter");
  for (const title of titles)
    await web.getByRole("checkbox", { name: `Select ${title}` }).check();
  await button(web, "Restore selected").press("Enter");
  await web.getByRole("status").filter({ hasText: "Items updated." }).waitFor();
  const restored = await syncNow(first, client);
  assert.equal(
    restored.ciphers.filter((item) => item.deletedDate != null).length,
    0,
  );
  for (const item of trashed)
    assert.equal(
      restored.ciphers.find(({ id }) => id === item.id)?.folderId,
      null,
    );
  await button(web, "All items").press("Enter");

  // The release-gated types are exercised as encrypted wire
  // fixtures by the Worker test. Create one through the real web form too.
  await button(web, "Add item").click();
  await app
    .getByRole("menuitem", { name: "Driver’s License", exact: true })
    .click();
  await web
    .getByLabel("Title", { exact: true })
    .fill("Fixture driver’s license");
  await web.getByLabel("License number", { exact: true }).fill("SYNTHETIC-DL");
  await button(web, "Save").press("Enter");
  await web
    .getByRole("heading", { name: "Fixture driver’s license" })
    .waitFor();
  await button(web, "Back").press("Enter");
  const withLicense = await syncNow(second, secondClient);
  assert.ok(
    withLicense.ciphers.some(
      ({ type, driversLicense }) =>
        type === 7 && /^2\./u.test(driversLicense.licenseNumber),
    ),
  );
  const otherProfile = await syncNow(first, client);
  assert.deepEqual(otherProfile.ciphers, withLicense.ciphers);
  console.log(
    "PASS Stock import reached both profiles and Orumai. Folder movement, archive, bulk Trash and Restore kept the same IDs.",
  );

  const plain = JSON.parse(await webExport(app, web, password, "json"));
  assert.ok(
    plain.items.some(
      ({ type, driversLicense }) =>
        type === 7 && driversLicense.licenseNumber === "SYNTHETIC-DL",
    ),
  );
  const csv = await webExport(app, web, password, "csv");
  assert.ok(csv.includes("Imported fixture login"));
  assert.equal(csv.includes("Edited fixture card"), false);
  const toRestore = await webExport(
    app,
    web,
    password,
    "protected",
    protectedPassword,
  );
  assert.equal(JSON.parse(toRestore).passwordProtected, true);
  assert.equal(toRestore.includes("synthetic-import-login-password"), false);

  const stockCsv = await stockExport(secondClient, password, "csv");
  assert.ok(stockCsv.includes("Imported fixture login"));
  assert.equal(stockCsv.includes("Edited fixture card"), false);
  const stockJson = JSON.parse(
    await stockExport(secondClient, password, "json"),
  );
  assert.ok(stockJson.items.some(({ name }) => name === "Edited fixture card"));
  const accountRestricted = await stockExport(
    secondClient,
    password,
    "encrypted_json",
  );
  const restricted = JSON.parse(accountRestricted);
  assert.equal(restricted.encrypted, true);
  assert.notEqual(restricted.passwordProtected, true);
  assert.match(restricted.encKeyValidation_DO_NOT_EDIT, /^2\./u);
  assert.equal(
    accountRestricted.includes("synthetic-import-login-password"),
    false,
  );
  const stockProtected = await stockExport(
    secondClient,
    password,
    "encrypted_json",
    protectedPassword,
  );
  assert.equal(JSON.parse(stockProtected).passwordProtected, true);
  assert.equal(
    stockProtected.includes("synthetic-import-login-password"),
    false,
  );
  console.log(
    "PASS Stock and Orumai exported JSON, CSV and password-protected JSON. Stock also exported account-restricted JSON.",
  );
  return { plain, toRestore, stockProtected };
};

const canonical = (vault) => {
  const names = new Map(vault.folders.map(({ id, name }) => [id, name]));
  return {
    folders: vault.folders.map(({ name }) => name).sort(),
    items: vault.items
      .map(({ id, folderId, ...item }) => ({
        ...item,
        folder: names.get(folderId) ?? null,
      }))
      .sort((left, right) => left.name.localeCompare(right.name)),
  };
};

export const restoreIntoFreshVault = async ({
  app,
  password,
  plain,
  toRestore,
  stockProtected,
}) => {
  const web = app.locator("orumai-vault-reader");
  await app.getByRole("link", { name: "Vault", exact: true }).click();
  await app.getByLabel("Vault master password", { exact: true }).fill(password);
  await app
    .getByLabel("Confirm vault master password", { exact: true })
    .fill(password);
  await button(app, "Create vault").click();
  await unlockWeb(web, password);
  if (!plain) return;
  await importWeb(web, toRestore, protectedPassword);
  const restored = JSON.parse(await webExport(app, web, password, "json"));
  assert.ok(
    isDeepStrictEqual(canonical(restored), canonical(plain)),
    "Portable reimport changed an item or folder field",
  );
  const oldIds = new Set(plain.items.map(({ id }) => id));
  assert.ok(restored.items.every(({ id }) => !oldIds.has(id)));
  await importWeb(web, stockProtected, protectedPassword);
  assert.equal(
    await web
      .locator(".vault-row")
      .filter({ hasText: "Imported fixture login" })
      .count(),
    2,
  );
  console.log(
    "PASS A fresh vault recovered all supported Orumai export fields and accepted Bitwarden’s password-protected export.",
  );
};

const passkeyName = "Disposable passkey login";
const relyingPartyName = "Orumai passkey fixture";
const fixtureUser = "passkey-fixture@example.net";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest();
const fromBase64Url = (value) => Buffer.from(value, "base64url");

const selectPasskey = (site) =>
  site
    .context()
    .waitForEvent("page", { timeout: 20_000 })
    .then(async (popup) => {
      await popup
        .locator("app-fido2-cipher-row button")
        .filter({ hasText: passkeyName })
        .click({ timeout: 20_000 });
    });

export const captureFixturePasskey = async ({
  app,
  web,
  source,
  client,
  password,
  siteUrl,
  syncNow,
}) => {
  await app.bringToFront();
  await button(web, "Add item").click();
  await app.getByRole("menuitem", { name: "Login", exact: true }).click();
  await web.getByLabel("Title", { exact: true }).fill(passkeyName);
  await web.getByLabel("Username", { exact: true }).fill(fixtureUser);
  await web.getByLabel("Website", { exact: true }).fill(siteUrl);
  await button(web, "Save").press("Enter");
  await button(web, "Back").press("Enter");
  await syncNow(source, client);

  const site = await source.context.newPage();
  await site.goto(siteUrl);
  await site.bringToFront();
  const challenge = randomBytes(32).toString("base64url");
  const userHandle = randomBytes(32).toString("base64url");
  const [{ publicKey, rawId, verified }] = await Promise.all([
    site.evaluate(
      async ({ challenge, userHandle, fixtureUser, relyingPartyName }) => {
        const credential = await navigator.credentials.create({
          publicKey: PublicKeyCredential.parseCreationOptionsFromJSON({
            rp: { name: relyingPartyName, id: location.hostname },
            user: {
              id: userHandle,
              name: fixtureUser,
              displayName: "Fixture User",
            },
            challenge,
            pubKeyCredParams: [{ type: "public-key", alg: -7 }],
            authenticatorSelection: {
              residentKey: "required",
              userVerification: "required",
            },
            attestation: "none",
            timeout: 30_000,
          }),
        });
        return {
          verified: Boolean(
            new Uint8Array(credential.response.getAuthenticatorData())[32] & 4,
          ),
          publicKey: credential.toJSON().response.publicKey,
          rawId: credential.id,
        };
      },
      { challenge, userHandle, fixtureUser, relyingPartyName },
    ),
    selectPasskey(site),
  ]);
  await site.close();
  assert.ok(verified, "Registration did not verify the user");
  const sync = await syncNow(source, client);
  await client.bringToFront();
  const exported = JSON.parse(await stockExport(client, password, "json"));
  const item = exported.items.find(({ name }) => name === passkeyName);
  const [passkey] = item.login.fido2Credentials;
  assert.equal(passkey.rpId, new URL(siteUrl).hostname);
  assert.equal(passkey.userHandle, userHandle);
  assert.equal(passkey.counter, "0");
  const stored = sync.ciphers.find(({ id }) => id === item.id)?.login
    .fido2Credentials[0];
  assert.ok(stored, "Sync did not return the registered passkey");
  for (const [field, value] of Object.entries(passkey)) {
    if (field !== "creationDate" && value != null)
      assert.ok(
        stored[field]?.startsWith("2."),
        "A passkey field was not encrypted on sync",
      );
  }
  // Exercise legacy nonzero counters with the same registered signing key.
  passkey.counter = "1";
  console.log(
    "PASS Stock Bitwarden registered and exported a fixture passkey.",
  );
  return {
    contents: JSON.stringify({ encrypted: false, folders: [], items: [item] }),
    sync,
    publicKey,
    rawId,
    userHandle,
  };
};

export const importFixturePasskey = async ({
  app,
  profile,
  client,
  password,
  siteUrl,
  fixture,
  syncNow,
  openItem,
}) => {
  await app.bringToFront();
  const web = app.locator("orumai-vault-reader");
  await importWeb(web, fixture.contents);
  await web
    .locator(".vault-row")
    .filter({ hasText: passkeyName })
    .press("Enter");
  await web.getByText("Saved in this login", { exact: true }).waitFor();
  await button(web, "Edit").press("Enter");
  await web.getByLabel("Username", { exact: true }).fill("edited@example.net");
  await button(web, "Save").press("Enter");
  await web.getByText("edited@example.net", { exact: true }).waitFor();
  await button(web, "Back").press("Enter");
  const imported = (await syncNow(profile, client)).ciphers.find(
    ({ login }) => login?.fido2Credentials?.length,
  );
  assert.ok(imported);

  const site = await profile.context.newPage();
  await site.goto(siteUrl);
  await site.bringToFront();
  const challenge = randomBytes(32).toString("base64url");
  const [credential] = await Promise.all([
    site.evaluate(
      async ({ challenge, rawId }) => {
        const result = await navigator.credentials.get({
          publicKey: PublicKeyCredential.parseRequestOptionsFromJSON({
            challenge,
            rpId: location.hostname,
            allowCredentials: [{ type: "public-key", id: rawId }],
            userVerification: "preferred",
            timeout: 30_000,
          }),
        });
        return result.toJSON();
      },
      { challenge, rawId: fixture.rawId },
    ),
    selectPasskey(site),
  ]);
  assert.equal(credential.rawId, fixture.rawId);
  assert.equal(credential.response.userHandle, fixture.userHandle);
  const clientData = fromBase64Url(credential.response.clientDataJSON);
  const { type, origin, challenge: answered } = JSON.parse(clientData);
  assert.equal(type, "webauthn.get");
  assert.equal(origin, new URL(siteUrl).origin);
  assert.equal(answered, challenge);
  const authData = fromBase64Url(credential.response.authenticatorData);
  assert.deepEqual(authData.subarray(0, 32), sha256(new URL(siteUrl).hostname));
  assert.ok(
    authData[32] & 1,
    "The authenticator did not confirm user presence",
  );
  assert.equal(authData.readUInt32BE(33), 2);
  assert.ok(
    verify(
      "sha256",
      Buffer.concat([authData, sha256(clientData)]),
      createPublicKey({
        key: fromBase64Url(fixture.publicKey),
        format: "der",
        type: "spki",
      }),
      fromBase64Url(credential.response.signature),
    ),
    "Bitwarden's assertion signature did not match the registered public key",
  );
  await site.close();

  await app.bringToFront();
  const result = JSON.parse(await webExport(app, web, password, "json"));
  const [saved] = result.items.find(({ name }) => name === passkeyName).login
    .fido2Credentials;
  const [original] = JSON.parse(fixture.contents).items[0].login
    .fido2Credentials;
  // The SDK serializes UTC differently on export and on edit.
  const normalize = (passkey) => ({
    ...passkey,
    creationDate: passkey.creationDate
      .replace(/\+00:00$/u, "Z")
      .replace(/(\.\d*?)0+Z$/u, "$1Z")
      .replace(".Z", "Z"),
  });
  assert.ok(
    isDeepStrictEqual(normalize(saved), {
      ...normalize(original),
      counter: "2",
    }),
    "The re-exported passkey changed beyond the signature counter",
  );
  console.log(
    "PASS A fresh Bitwarden profile signed in with an imported passkey and Orumai re-exported its updated counter.",
  );

  await openItem(client, passkeyName);
  await button(client, "Edit").click();
  await button(client, "Remove passkey").click();
  await button(client.getByRole("dialog"), "Delete").click();
  await button(client, "Save").click();
  const removed = (await syncNow(profile, client)).ciphers.find(
    ({ id }) => id === imported.id,
  );
  assert.ok(
    removed.login.fido2Credentials.length === 0,
    "The passkey was not removed",
  );
  console.log(
    "PASS Removing the passkey in Bitwarden kept the login and cleared the passkey on sync.",
  );
};
