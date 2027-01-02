# Orumai passkey probe

The default build only tests discovery. It has no signing key, declines
registration and never returns a credential. The opt-in
[registration and sign-in build](#registration-and-sign-in-on-macos) creates
one disposable passkey. The [encrypted recovery build](#encrypted-vault-recovery)
also saves that passkey to a disposable local Orumai vault. All three
builds are separate from the Orumai app and never connect to a personal vault.

## Run on a Mac

1. Open `PasskeyProbe.xcodeproj` with Xcode. Under Signing & Capabilities,
   select your development team for **PasskeyProbe** and **Provider**.
   Keep the AutoFill Credential Provider capability on both targets.
   [Apple's capability table](https://developer.apple.com/help/account/reference/supported-capabilities-macos)
   excludes the free Personal Team. An unsigned build only checks compilation.
2. Run **PasskeyProbe** on My Mac. Use **Enable provider** or **AutoFill
   settings** to turn on just **PasskeyProbe**. Leave other providers unchanged.
   This setting applies to your macOS account across browser profiles.
3. From the repository root run
   `bun --no-env-file scripts/bitwarden-e2e/native-passkeys.ts --provider`.
   The [fixture](../../../scripts/bitwarden-e2e/README.md) opens a separate
   Chrome profile with browser extensions disabled. Use **Refresh** in the
   probe after returning from Settings.
4. Repeat the four browser actions at each stage below. Look for the exact
   account **picker@orumai.test** on **passkeys.orumai.test** in a picker
   or native confirmation sheet. Cancel each picker before approval.
   For **Test form autofill**, click **Username**, inspect Chrome's suggestions,
   press Escape and click **Cancel** on the page. Repeat after a reload if the
   page was open during a store change. Never type account details.
   A generic provider choice or cancellation alone is inconclusive. If Chrome
   cannot access the system passkey list, record that as a separate permission
   issue.

| Observed on Chrome 159 and macOS 27.0.1 | Discover passkey | Try known ID | Try unknown ID | Test form autofill |
| --- | --- | --- | --- | --- |
| Before publishing | Absent | Absent | Absent | Absent |
| After **Publish identity** | Offered | Offered | Absent | Offered after reload |
| After **Remove identity** | Absent | Absent | Absent | Absent |

The known and unknown IDs differ by one byte and both specify internal
transport. The fixture requires user verification throughout. The host
reads its own [identity store](https://developer.apple.com/documentation/authenticationservices/ascredentialidentitystore)
to check each change. If the host can only confirm the count, verify the
account, provider and ID match in the browser. Confirm the store is empty
after removal. This test covers discovery only. A signed assertion against
a fresh challenge is a separate test.

Remove the test identity, repeat the checks, switch off **PasskeyProbe** in
AutoFill settings, then refresh the host to confirm **Provider off**.
Quit the host and press Ctrl-C in the fixture terminal. Remove any temporary
copy of the probe from Applications. If the app is unable to remove an
identity, disabling this provider clears its store.

## Sign locally without editing the project

After signing in to Xcode, use the team ID from your individual developer
account for both targets. Automatic provisioning may register this Mac,
the two probe bundle IDs and development signing assets on that team.
From this directory, with `DEVELOPMENT_TEAM` set in your shell, run

```sh
unset SDKROOT
work=$(mktemp -d)
xcodebuild -project PasskeyProbe.xcodeproj -scheme PasskeyProbe \
  -configuration Debug -destination 'platform=macOS' -derivedDataPath "$work/mac" \
  DEVELOPMENT_TEAM="${DEVELOPMENT_TEAM:?Set the signing team ID}" \
  -allowProvisioningUpdates -allowProvisioningDeviceRegistration build
```

The temporary build path did not appear in AutoFill settings on the test
Mac. Install the signed app in the user Applications folder and register
its extension. The following commands stop if that destination exists.

```sh
(
  set -e
  app="$HOME/Applications/PasskeyProbe.app"
  test ! -e "$app" && test ! -L "$app" || exit 1
  mkdir -p "$HOME/Applications"
  mv -n "$work/mac/Build/Products/Debug/PasskeyProbe.app" "$app"
  codesign --verify --deep --strict "$app"
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$app"
  pluginkit -a "$app/Contents/PlugIns/Provider.appex"
  open "$app"
)
```

If signing reports an ineligible membership, check the same team's
[Certificates, Identifiers & Profiles](https://developer.apple.com/account/resources/)
page. An eligibility error on that page affects provisioning independently
of Chrome. [Apple's access guide](https://developer.apple.com/help/account/access/resolving-access-issues)
lists membership, role and agreement checks.

## Discovery results

An individual Apple Developer Program team successfully signed the Mac
app and embedded extension. Both signatures and embedded development
profiles included the AutoFill entitlement. macOS registered the extension
with PlugInKit. This step alone does not enable it as an AutoFill provider.

Chrome 159.0.8154.113 ran in a fresh profile with extensions disabled.
With the provider enabled and empty, discovery offered a phone or security
key. Neither internal ID matched. After publication the macOS sheet showed
`picker@orumai.test` from **PasskeyProbe** for discovery and the exact ID,
even while the host was closed. Cancelling discovery also showed the
account in Chrome's own chooser. The one-byte mismatch yielded no result.
The existing page's username field initially offered only another device.
After a reload, it listed the account and provider. After removal the
suggestion was gone both before and after reloading.

The first read after publishing crashed in Swift's typed array access.
macOS returned one object that did not conform to the declared
`ASCredentialIdentity` protocol. The host now checks the Objective-C
array safely and reports an unverified entry in this case. After relaunch
the count was one, Chrome still matched the known ID, and targeted removal
returned the store to zero. No prompt was approved and no passkey was created.

Two disposable iPhone simulators listed the provider under AutoFill.
On iOS 18.4 the save call returned without throwing, but the identity
store returned no entries, including after relaunch. On iOS 27.2 the
credential helper reported a communication failure and the host couldn't
confirm enablement. Neither result establishes discovery or persistence.

## Build and test without a team

From this directory on a Mac with Xcode, run the matching checks, then
build the unsigned Mac app and an iOS Simulator app. Neither command
enables the provider. The simulator has its own AutoFill settings and
cannot publish an identity to the Mac.

```sh
unset SDKROOT
work=$(mktemp -d)
xcrun --sdk macosx swiftc -swift-version 6 Identity.swift Tests/main.swift -o "$work/test"
"$work/test"
xcodebuild -project PasskeyProbe.xcodeproj -scheme PasskeyProbe \
  -destination 'platform=macOS' -derivedDataPath "$work/mac" CODE_SIGNING_ALLOWED=NO build
xcodebuild -project PasskeyProbe.xcodeproj -scheme PasskeyProbe \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath "$work/ios" build
```

## Registration and sign-in on macOS

### Live results

On macOS 27.0.1, Chrome 159.0.8154.113 routed all three operations through
the signed Orumai provider with Chrome extensions disabled. The test used
macOS device-owner authentication each time. No Touch ID accessory was
paired. The biometric-only build compiled but was not exercised.

| Browser operation | Result at the local HTTPS site |
| --- | --- |
| Register `probe@orumai.test` | Accepted the credential ID and P-256 public key |
| Sign in with the registered ID | Verified the signature over a fresh challenge |
| Sign in with no ID supplied | Chrome offered the same account and the site verified a second signature |

The first registration attempt with device-bound flags failed after the
provider had saved its key and AutoFill entry. A noninteractive Keychain
lookup returned `errSecInteractionNotAllowed` even for attributes. The host
now treats that result as a protected item and can delete it without reading
the private key. Both records were removed before retrying and again after
the successful run. The host confirmed **Test key Absent**, **AutoFill entry
Absent** and **Provider Off** before uninstall.

**Simulation boundary.** macOS rejected the device-bound registration with
authorization error 14 (missing flag). For this isolated test only, the
provider reported backup eligibility and backup state (BE and BS) on
registration and sign-in, consistent with [Apple's provider guidance](https://developer.apple.com/forums/thread/813844).
The test key stayed on the Mac. Nothing was backed up or synced. A production
provider must report the actual [credential backup state](https://www.w3.org/TR/webauthn-3/#sctn-credential-backup).
The [recovery test](#encrypted-vault-recovery) below exercises an encrypted
backup with a second client on the same physical Mac.

### Reproduce the live test

The opt-in build uses the same two probe bundle IDs. Remove any previous
test identity and disable the previous probe before switching builds.
Use the signing steps above with `-xcconfig Roundtrip.xcconfig` added to
the macOS build command. This build requires enrolled biometrics by
default. To allow the system's device-owner authentication policy instead,
explicitly add `PROBE_OWNER_AUTH=PROBE_DEVICE_OWNER` to the same command.
The host shows the verification method selected at build time.

1. Install the signed probe as above. Enable only **PasskeyProbe** alongside
   the existing providers. Refresh the app and check that both **Test key**
   and **AutoFill entry** are absent.
2. From the repo root, run
   `bun --no-env-file scripts/bitwarden-e2e/native-passkeys.ts --roundtrip`.
   Keep the same page loaded through all three steps. The local server
   stores only the pending challenge, registered credential ID and public
   key in memory. Each new request supersedes the previous challenge.
3. Click **Register with PasskeyProbe**. In the macOS sheet explicitly
   choose **Save in PasskeyProbe** for **passkeys.orumai.test**. Cancel if
   it is unavailable. Another provider may be preselected. Verify the
   test account **probe@orumai.test** and choose **Verify in macOS**.
   Authenticate only in the system dialog.
4. After the page verifies registration, use **Sign in by ID** and then
   **Discover passkey**. Confirm the same account and provider each time.
   Each request requires fresh local authentication. Check that the page
   reports two verified signatures.
5. In Orumai Probe, click **Refresh**, then **Remove test passkey**.
   Verify that both the key and the AutoFill entry are absent. Turn off
   **PasskeyProbe** in Settings, refresh the host, quit it and remove the
   test app. Ctrl-C stops the test server and removes the test profile.
   Always check for a saved key after a cancelled or timed-out registration.
   Disabling AutoFill alone does not delete this Keychain item.

The test vault contains a single device-only Keychain item with a user
presence or current-biometry access control. The app and extension share
only their dedicated access group. The private key is a software P-256 key
generated by CryptoKit. The probe neither syncs nor backs it up. Its
credential ID prefix helps catch accidental use of another provider.
With `none` attestation, the verifier cannot establish the provider's
identity from that prefix. Verify the system sheet as well.

### Offline checks

The local verifier accepts only this fixture's ES256 format. It checks the
challenge, origin, RP ID, credential ID, user handle on sign-in, presence and
verification flags, and both signatures. For a reproducible offline test,
run the following from the repo root on a Mac with Xcode.

```sh
bun --no-env-file scripts/bitwarden-e2e/probe-contract.ts
bun --bun vitest run scripts/bitwarden-e2e/probe-rp.test.ts
```

The first command connects an in-memory Swift test key to the Bun verifier.
No AutoFill provider, browser, local authentication, or Keychain item is
involved. The second tests invalid responses, expiry and replay.

## Encrypted vault recovery

Chrome 159.0.8154.113 on macOS 27.0.1 registered a passkey through the
signed Mac provider with extensions disabled. The local site verified four
fresh ES256 signatures against that registration's public key.

| Client | With a credential ID | Without a credential ID |
| --- | --- | --- |
| Chrome through the macOS credential provider, using device-owner authentication | Verified | Verified |
| Swift recovery client in a new iOS 27.2 simulator | Verified | Verified |

The simulator runs a new Swift process for each challenge. It receives a
freshly fetched encrypted snapshot, a random fixture vault password and
the request over stdin. It builds synthetic WebAuthn client data and flags.
This tests key recovery and signing on iOS. It does not exercise iOS AutoFill,
Safari, Face ID, device pairing or physical device loss. All storage is
temporary and local to one Mac. Production backup flags and offline behavior
still need a policy for unavailable or failed sync.

### How the test works

1. The [local Worker harness](../../../scripts/bitwarden-e2e/probe-worker.ts)
   builds the Orumai Worker and applies the repository migrations to a fresh
   Miniflare D1 database. It creates a new account and sets up the vault via
   the regular API. Account and vault passwords are independent and random.
2. After macOS verification, the extension creates the P-256 credential.
   [The Swift codec](ProbeVaultCodec.swift) encrypts the login and passkey
   fields with a new item key and wraps that key under the vault key. The
   probe accepts only its one test site, user and vault format.
3. [The signed host](ProbeVaultSync.swift) exchanges data with the test
   runner over pipes. The extension and host share a device-only Keychain
   group containing a user-presence-protected fixture unlock secret and
   temporary encrypted records. The runner handles account authentication
   and sends only encrypted login fields and required metadata to the Worker.
   It uses the encrypted import route because the normal web editor cannot
   create passkey fields. No production API was changed.
4. The runner restarts the Worker, signs in again and reads the snapshot
   from `/api/vault/items`. Before completing registration, the extension
   decrypts that snapshot and checks the original ID and public key.
   Mac assertions unlock the encrypted snapshot each time.
5. After Chrome registers, the runner restarts the Worker again, signs in
   afresh and fetches the snapshot for the simulator. The local site checks
   both responses and rejects replays. No original private key is handed
   directly to the simulator.

### Run without signing or UI

From the repo root on a Mac with Xcode and an iOS 18.4 or newer simulator
runtime, run the following command.

```sh
bun --no-env-file scripts/bitwarden-e2e/probe-recovery.ts
```

The synthetic Mac client exits before recovery begins. The iOS client
must reject an incorrect vault password, a modified authentication code,
an empty snapshot and an unrelated credential ID. This run also exports
the recovered login through Orumai's password-protected web JSON format
in memory, imports it, re-encrypts it with a fresh item key and verifies a
new simulator signature. It needs no Chrome profile or Keychain access.

### Run with Chrome and macOS authentication

1. Use the [Mac signing instructions](#sign-locally-without-editing-the-project)
   with `-xcconfig Recovery.xcconfig`. Add
   `PROBE_OWNER_AUTH=PROBE_DEVICE_OWNER` for Mac password support. Use this
   configuration alone. It includes the round-trip settings.
2. Install and enable only the signed probe as above. Check **Vault session**,
   **Encrypted login** and **AutoFill entry** are all absent. Run
   `bun --no-env-file scripts/bitwarden-e2e/native-passkeys.ts --recovery`
   from the repository root. The runner prepares a disposable iPhone
   simulator and a temporary signed copy of Chrome with a clean profile.
3. Follow the [registration steps](#reproduce-the-live-test). Choose
   **PasskeyProbe** explicitly. Wait for the registration row to confirm
   both simulator signatures, then run both Mac sign-in steps.
4. Even on cancellation or failure, use **Remove test passkey** in the host.
   Refresh and confirm all three records are absent. Disable the probe in
   AutoFill settings, verify **Provider Off**, quit the host and uninstall
   the test copy. Press Ctrl-C in the fixture terminal to remove the local
   database, simulator, browser copy, temporary certificate and profile.
   Reinstall the same signed recovery build if interrupted before clearing
   the Keychain records.
