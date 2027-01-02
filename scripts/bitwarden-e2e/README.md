# Bitwarden Chrome end-to-end test

For the main [Apple apps](../../apps/apple/README.md), run
`bun --no-env-file scripts/bitwarden-e2e/apple-client.ts` to test the shared
AutoFill settings and provider against a disposable Worker. A real session
cookie stands in for WebKit. Each client enrolls, rejects an offline request,
refreshes suggestions, fills a password and verification code and clears
access after sign-out. The test checks both native codes against the web
generator using the same disposable encrypted seed.
The Mac registers a passkey and an iPhone simulator recovers it. The script
substitutes device approval, Keychain and the suggestion store, and verifies
each client's signature over a different challenge independently of Chrome.

## Inspect Chrome's macOS passkey picker

Run `bun --no-env-file scripts/bitwarden-e2e/native-passkeys.ts` on a Mac
with OpenSSL and Google Chrome in `/Applications`. This opens a temporary
profile of the installed, signed browser with extensions disabled. Only
that process maps `passkeys.orumai.test` to loopback and trusts the test
certificate's public key. No changes to DNS or Keychain are needed.

**Cancel each prompt before approving anything.** macOS providers can
write to personal vaults even from a temporary Chrome profile. Note which
providers or fallbacks appear for each button. The page discards all
responses and the server accepts only GET requests for the page. Press
Ctrl-C in the terminal to quit the test Chrome and remove its profile.

Observed on macOS 27.0.1 and Chrome 159.0.8154.113 with no matching passkey
and user verification required throughout.

| Request | Picker |
| --- | --- |
| Create a discoverable passkey | macOS offered an enabled third-party provider alongside Apple Passwords |
| Sign in without an allow list | Chrome offered a phone or tablet by QR code and a security key |
| Sign in with a random credential ID | Same fallbacks |
| Restrict a random credential ID to internal transport | Chrome reported no available passkeys |

This establishes that the registration picker can show third-party providers.
The discovery probe below tests account matching without creating a passkey.
The [local registration and sign-in test](#test-local-registration-and-sign-in)
verifies both sign-in paths with a disposable signing key.

Bitwarden Desktop 2026.10.4 was installed but absent from the picker.
That release [gates native sync](https://github.com/bitwarden/clients/blob/desktop-v2026.10.4/apps/desktop/src/autofill/services/desktop-autofill.service.ts#L120-L159)
on [a flag that defaults off](https://github.com/bitwarden/clients/blob/desktop-v2026.10.4/libs/common/src/enums/feature-flag.enum.ts#L144).
[Orumai's compatibility config](../../apps/web/src/server/bitwarden/wire.ts)
supplies no override. Provider enablement in macOS is a separate setting.
The picker alone cannot establish why a provider is absent.

### Test Orumai provider discovery

Use the [standalone Apple probe](../../apps/apple/PasskeyProbe/README.md)
and run `bun --no-env-file scripts/bitwarden-e2e/native-passkeys.ts --provider`.
This variant removes registration and disallows it via Permissions Policy.
It compares discovery, an allowed fixture ID, an unrelated control ID and
[conditional passkey suggestions](https://web.dev/articles/passkey-form-autofill)
in a username field. Each request must finish or be cancelled before the next.
Cancel the picker each time. No vault connection or master password is needed.

### Test local registration and sign-in

Follow the [signed macOS round-trip instructions](../../apps/apple/PasskeyProbe/README.md#registration-and-sign-in-on-macos)
before using `--roundtrip`. This separate mode accepts two same-origin JSON
POST endpoints for issuing challenges and verifying responses. It creates
one disposable passkey when you approve the selected provider. Choose
**PasskeyProbe** explicitly. The provider and server simulate the backup flags
of a synced credential. The test key stays on this Mac. Clean it up in the
probe even if registration fails. The offline contract check uses no Keychain
or browser and runs with `bun --no-env-file scripts/bitwarden-e2e/probe-contract.ts`.

### Recover a native passkey from Orumai

On a Mac with Xcode and an iPhone simulator runtime, run
`bun --no-env-file scripts/bitwarden-e2e/probe-recovery.ts`. A Swift Mac
client creates an encrypted login. After a local Worker restart, a fresh
simulator client recovers the same passkey and signs a new challenge.
The test also covers a protected web export and import, rejected recovery
attempts and replay protection. It requires no signing team.

For the live Chrome variant, follow the [signed recovery instructions](../../apps/apple/PasskeyProbe/README.md#encrypted-vault-recovery)
before using `--recovery`. This mode writes to the probe's device-only
Keychain group and a temporary local Orumai vault. Clear the probe session
in the host even if the browser test is interrupted.

## Test the stock browser extension

Run from the Orumai repository root.

```sh
bun scripts/bitwarden-e2e/run.ts
```

For a focused passkey run, use `bun scripts/bitwarden-e2e/run.ts --passkeys`. This runs registration, sync, export, Worker restart, import into a fresh vault, login editing, authentication, counter verification and passkey removal. The only relying party is a disposable local HTTPS site.

The runner needs Bun, Node, OpenSSL, and a graphical desktop. It checks the SHA-256 of the stock [Bitwarden Chrome 2026.11.1 release](https://github.com/bitwarden/clients/releases/tag/browser-v2026.11.1) and loads the archive unchanged into temporary Chrome for Testing profiles. Set `ONEAPP_BITWARDEN_E2E_CHROME` to an existing Chrome for Testing executable to reuse a browser download.

The runner builds the Worker and web assets, starts local workerd through Miniflare, and applies the repository migrations to a temporary on-disk D1 database, with a private local R2 bucket persisted to disk. It provisions a disposable Orumai account, opens **Vault**, and completes setup through the real web form. It checks that the request contains the wrapped keys, public key, key ID, and KDF salt, and that the vault is ready after reloading.

The pinned extension reuses the Orumai session to authorize with PKCE, syncs the empty vault, and unlocks it with the same master password while Chrome is offline. In the first Chrome profile, the runner saves a login through the Bitwarden form and checks that the request carries encrypted values.

The runner opens a fresh second profile, authorizes it separately, and checks that it syncs and unlocks the same login. It opens the login for editing in both profiles, rotates the password in the first profile, and confirms the extension displays the conflict when the second profile attempts to save its stale edit. The second profile uses **Sync now**, then Bitwarden fills the username and rotated password on a separate local HTTPS fixture site.

The first profile sends the login to Trash. The runner checks that the second profile's pending edit is rejected, restarts workerd, and verifies that the second profile sees the item in Trash and no longer autofills it. The first profile restores the item, and the second profile syncs and autofills the same login again.

The first profile creates and edits a Secure Note. The runner checks that the title and body are encrypted on the wire, then syncs the vault in the second profile and opens the updated note offline. It also checks that the existing login still autofills with the note in the vault.

The Orumai web vault rejects an incorrect master password and opens both Bitwarden items after a local unlock. The runner checks the encrypted snapshot, reveals the login password, and verifies the page clears decrypted values on lock and navigation.

The runner creates a Secure Note in Orumai and checks the encrypted request. It simulates a lost response after the save, retries with the same ciphertext, and confirms the second Bitwarden profile syncs a single copy and opens it offline.

The runner edits the note in Orumai, checks the encrypted update and item revision, and opens the updated note offline in Bitwarden. It then saves a newer Bitwarden edit while an older draft is open in Orumai, checks that Orumai rejects the stale save and keeps the draft, and reloads the latest note.

The runner creates a personal login in Orumai and checks that the title, username, password, website, and Bitwarden URI checksum are encrypted on the wire. The second Bitwarden profile syncs the login and autofills it on a separate HTTPS fixture host. The original login still autofills on its own host.

The runner rotates the password in Orumai and verifies the encrypted update, retained item key, and encrypted password history. Bitwarden syncs and autofills the rotated password. A newer Bitwarden rotation then causes Orumai to reject a stale save and retain the unsaved draft until the user reloads the latest login.

The runner moves a login to Trash in Orumai and opens it from Trash after restarting the Worker. Bitwarden syncs the trashed login and leaves both fields blank on the matching site. After Orumai restores the login, Bitwarden syncs the same item ID and autofills the current credentials again.

The runner exchanges encrypted attachments in both directions. It retries a lost Orumai upload response, compares recovered bytes after a Worker restart, checks both clients’ ZIP downloads, and verifies that file removal and permanent item deletion clear the private R2 bucket.

The runner imports mixed synthetic records and folders through the stock import form, rotates a card’s title in Bitwarden, and checks folder movement, archive, bulk Trash and Restore, and a release-gated Driver’s License created in Orumai. It verifies both clients’ JSON, CSV and password-protected JSON exports and the stock account-restricted export. It imports protected exports into an independently initialized D1 vault and compares the resulting items and folders.

The stock extension registers a disposable passkey with both `residentKey` and `userVerification` set to `required`, checks the user verification flag on a local HTTPS site and exports it as Bitwarden JSON. Orumai imports it into the fresh vault and preserves it through a login edit. The extension signs a new WebAuthn challenge, the runner verifies the signature against the registered public key, and Orumai re-exports the updated signature counter. The runner then removes the passkey through Bitwarden and confirms the login remains.

Both Bitwarden devices appear in **Settings → Clients**. The runner revokes the second profile through that screen, checks that the server rejects its access and refresh tokens, and verifies that the first profile still syncs.

The runner restarts workerd with the restored item and checks that D1 held the vault, item, and device session. It also checks token rotation, duplicate-refresh handling, and sync of the saved revision with the refreshed access token.

Run `bun scripts/bitwarden-e2e/run.ts --seeded` to apply the login migration to an existing encrypted item and verify that the pinned extension can still sync and decrypt its username and password. All modes use synthetic credentials and log HTTP paths, methods, grant types, and status codes. The local authorization limit accommodates bursts of explicit syncs from the two test profiles. The seeded run also confirms a stock JSON export using the vault master password while offline.
