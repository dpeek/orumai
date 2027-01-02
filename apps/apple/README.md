# Orumai for Mac and iPhone

Open `apps/apple/Orumai.xcodeproj` in Xcode. The app targets share
`OrumaiCore` for sessions, encryption, device verification and request
matching. Both apps use WebKit for browsing and editing, with native
AutoFill settings in `OrumaiUI`. The two AutoFill extensions share one [provider controller](Sources/OrumaiProvider/CredentialProviderViewController.swift).

| Scheme         | Where to run                   | Entry point                                                             |
| -------------- | ------------------------------ | ----------------------------------------------------------------------- |
| `Orumai`       | macOS 14 or newer              | Choose **Vault** in the web app navigation or press **⌥⌘V**.            |
| `OrumaiMobile` | iPhone running iOS 18 or newer | Opens the web vault. Long-press the app icon for **AutoFill Settings**. |

## Daily Mac app

Run these commands from the repository root with Xcode and development
profiles for both the app and its provider. The installed app uses the
production service at `https://orumai.app`. Keep this copy in your Dock.

```sh
bun run apple:install
open "$HOME/Applications/Orumai.app"
```

- **Install** builds the native code in this checkout, including uncommitted
  changes. It takes a copy, runs the Swift tests, builds a hardened Release
  and checks both signatures, profiles, Keychain groups and AutoFill entitlements.
- **Update** with `bun run apple:update` when you want the native code for
  the deployed web release. It checks the production health revision against
  a fresh fetch of `origin/main` and builds from temporary files. It leaves
  your checkout alone. A published revision without a compatible Xcode
  project leaves an existing install in place. If the installed revision
  is newer, divergent or has different sources at the same commit, use
  `apple:install` to explicitly select your checkout.
- **Rollback** with `bun run apple:rollback` swaps the installed app with
  the last replaced copy in `~/Applications/.orumai-rollback/`. Run it again
  to swap back. This changes only the app and its provider. Local data and
  the deployed web app stay at their current versions.

Quit the installed app and close any open AutoFill sheet before replacing
it. Reopen it from the same path afterwards. Updates are manual. A web-only
change needs just **⌘R**. Matching native sources skip replacement unless a
profile is within 30 days of expiry. Renew profiles in Xcode before rebuilding.
For disposable installs, set `ORUMAI_APPLE_APPLICATIONS_DIR` to a private
test folder for all three commands.

## Local Mac development

Run `bun run apple:dev` to build and open **Orumai Dev** alongside the daily
app. It reuses the local Worker at `http://localhost:1337` or starts
`bun run dev` in the terminal. Press **Ctrl+C** there to stop the Worker
it started. Use the [local login](../../README.md#getting-started) for Dev.
For a separate port, run `ORUMAI_APPLE_DEV_PORT=1444 bun run apple:dev`.
Both the Dev app and provider use that local origin. WebKit keeps separate
browser data for each port.

For web changes, leave Dev open and reload as needed. For native changes,
quit just Dev and rerun the command. `bun run apple:build` builds without
starting the server or opening the app. The output is
`apps/apple/dist/Orumai Dev.app`. Set `ORUMAI_APPLE_OUTPUT_DIR` to move it.
In Xcode, run the **Orumai** scheme in Debug with a local Worker running.

## Signing

Configure the app and provider under **Signing & Capabilities** in Xcode
using the same paid team. The scripts detect an installed pair of Mac
profiles, or you can specify `DEVELOPMENT_TEAM` to select the team. They
never request provisioning updates. Without a matching pair or an explicit
team, Dev can use the Swift 6 Command Line Tools and SwiftPM for an ad hoc
build without AutoFill. Use **OrumaiMobile** in Xcode for
iPhone.

| Target               | Bundle ID              | Provider ID                     |
| -------------------- | ---------------------- | ------------------------------- |
| Daily Mac and iPhone | `com.dpeek.orumai`     | `com.dpeek.orumai.provider`     |
| Mac Dev              | `com.dpeek.orumai.dev` | `com.dpeek.orumai.dev.provider` |

Each signed app and provider share only their own Keychain group,
`$(AppIdentifierPrefix)<app-bundle-id>.autofill`. Dev has its own sign-in
and AutoFill identity. Enable providers separately in System
Settings if needed. Moving from the earlier `oneapp` bundle requires a
fresh sign-in. The installer leaves earlier storage untouched.

## Mac vault and AutoFill

Sign in once in the main Orumai window. Choose **Vault** in the web app
navigation or press **⌥⌘V** to unlock, search and edit items in that
window. Pressing the shortcut again leaves an open vault in place.
The web vault uses your master password and its own auto-lock preference.
Mac authentication authorizes AutoFill.

1. Set up your vault in Orumai first. Open **Orumai → Settings…** (**⌘,**)
   or **Vault → AutoFill Settings…**. The web app also offers **Settings →
   Account → This Mac → AutoFill settings…** in compatible Mac clients.
2. Enter the vault master password in the native Settings window. Choose
   **Enable AutoFill** and approve the system prompt. Orumai uses Touch ID
   when available. On a Mac without Touch ID, Mac authentication allows
   device-owner verification with your Mac password.
3. Use **Open System Settings…** to enable the matching provider in macOS.
   Back in Orumai, choose **Refresh Suggestions**. Websites, usernames and
   credential identifiers may appear in system suggestions. An authenticated
   provider request also refreshes suggestions from the latest vault.
4. **Turn Off AutoFill…** removes this device’s enrollment and suggestions.
   Signing out in the main window also removes them. The system provider
   switch is controlled separately in macOS.

Settings checks your account without downloading vault items. Enrollment,
an explicit refresh and provider requests fetch encrypted items as needed
and discard them after use. There is no separate Mac vault replica or
offline title search. On launch, Orumai removes the previous native
snapshot and its cache key. A matching AutoFill enrollment survives.
A private unlock for the former native window is retired and never grants
AutoFill. Neither operation changes server items.

### Scan an authenticator QR code on Mac

1. Display the website’s authenticator setup QR code in another app on
   the current desktop. Orumai can see behind its own window.
2. In Vault, add or edit a login and choose **Scan QR code** under
   **TOTP seed**. If macOS requests screen recording access, grant it
   to the app you are using. Dev and the daily app have separate permissions.
   Reopen the app if prompted and try again.
3. Orumai checks one still image per screen. If automatic detection finds
   no supported setup code, drag around the QR code on the dimmed screen.
   Press **Esc** to cancel. If multiple codes are found, select the account.
4. Check the account label in the Mac prompt. Choose **Use Code** or
   **Replace Seed** to preview a rotating code. Use it to finish the site's
   setup, then **Save** the login. Cancelling the edit discards the change.

ScreenCaptureKit excludes the daily and Dev apps. Vision reads the images
on this Mac. Orumai keeps them in memory only, without using the clipboard.
Only a confirmed `otpauth://totp/` value goes to the original login editor.
Closing the editor or editing the field invalidates any pending result.
The button needs both a compatible Mac app and web editor. Manual key entry
works without screen recording access.

### Apple app account handling

Each host reads the exact service’s Secure, HttpOnly account cookie
through WebKit and validates a new session with `/api/auth/requireSession`.
The earlier of the cookie and server deadlines applies. The app checks
for cookie changes even while Settings is closed. A replacement login
cannot inherit the previous login’s unlock key. The Settings link opens
a native window. No session credentials, passwords or vault keys pass
through a JavaScript bridge.

WebKit rejects the `__Host-` prefix on HTTP localhost. For Orumai Dev’s web
view only, the local Worker uses `orumai-dev-session` with the same Secure
and HttpOnly attributes. Production and native API requests retain the
standard cookie name. The alias requires the exact configured loopback
origin and the Dev user agent.

## iPhone vault and AutoFill

Open `apps/apple/Orumai.xcodeproj`, select **OrumaiMobile**, choose your
iPhone and run the app. The iPhone app opens at **Vault**. Sign in once in
that window and use the web navigation to reach the rest of Orumai. Your
master password still unlocks the web vault. Face ID or Touch ID verifies
AutoFill requests.

**When upgrading**, sign in again and set up AutoFill for this iPhone.
The old Safari sheet’s session stays in Safari. The app deletes the previous
native snapshot and its device-only key without reading either. An enrollment
bound to the former native session is removed. New launches retain enrollment
as long as the web session still matches. Server items are unaffected.
There is no offline vault or offline title search.

1. After signing in, touch and hold the Orumai Home Screen icon and choose
   **AutoFill Settings**. The matching web release also offers **Settings →
   Account → This iPhone → AutoFill settings…** in the app.
2. Check the account, enter the vault master password, tap **Enable
   AutoFill** and approve Face ID or Touch ID.
3. Tap **Open AutoFill Settings** and allow Orumai as a provider in iOS.
   Return to Orumai and tap **Refresh Suggestions**. As on Mac, iOS can
   see websites, usernames and credential identifiers for suggestions.
4. **Turn Off AutoFill** removes enrollment and suggestions. Signing out in
   the main window removes them too. The iOS provider switch is separate.

When you choose Orumai to sign in, the iPhone sheet starts Face ID or
Touch ID automatically. After verification, one matching credential fills
immediately. If several match, choose an account. In a combined picker,
each password and passkey counts separately. Passwords match the exact
website host, while passkeys match the relying party and any allowed IDs.
Choosing a specific suggestion in iOS limits the request to that entry.
Creating a new passkey still requires **Verify and create passkey**.

The app covers the window in the app switcher. **Save vault edits before
switching apps.** Going into the background locks the vault, clears vault
drafts and cancels pending exports, even with **Lock on sign out** selected.
Other workspace pages stay open. If WebKit cannot confirm the vault lock,
the app opens a fresh view. Choose a destination in Files to keep an export
or attachment. The staging file is removed after saving or cancelling.

### Scan an authenticator QR code on iPhone

1. On another device, display the website’s authenticator setup code.
   In Orumai on iPhone, add or edit a login and tap **Scan QR code**.
2. Allow camera access if prompted. Point the camera at the setup code.
   If several codes are visible, tap the one you want.
3. Verify the account label. Tap **Use Code** or **Replace Seed** to see
   the rotating code. **Scan Again** lets you choose another account.
4. Finish setup on the website and tap **Save** in Orumai. Cancelling
   the edit leaves the saved login unchanged.

The native camera scanner only accepts supported authenticator setup codes.
Only the confirmed setup value enters the login editor. Orumai cancels the
scan if you leave the app. When camera access is unavailable, use the site's
manual setup key in **TOTP seed**.

## Credential providers

The device-only Keychain entry holds a derived unlock key bound to the
session and wrapped vault key. Biometric enrollment uses Apple’s
[biometryCurrentSet](https://developer.apple.com/documentation/security/secaccesscontrolcreateflags/biometrycurrentset).
Only an AutoFill enrollment includes the account session in this protected
entry. Signing out, losing access or replacing the bound session or master
key wrapper invalidates enrollment. The extension requires fresh device
verification and a live vault fetch. Its account selection expires after
one minute and can authorize one operation.

**Passwords** require an eligible login with a verified HTTPS URI checksum.
Orumai matches the exact DNS host and skips archived, protected and
unsupported URI rules. For a system-selected suggestion Apple supplies the
credential identity. The provider checks it against the refreshed vault.
Orumai does not inject scripts into browser pages.

**Verification codes** use the same website checks as passwords. On macOS
15+ and iOS 18+, choose **Refresh Suggestions** after updating Orumai. On
a site that requests a one-time code, choose Orumai and verify on the
device. If the system provides no website or selected identity, the provider
declines the request. An entry without a username uses its host as the label.
The system index gets a separate identity for the code. The seed stays out
of suggestions. Orumai generates the code locally at fill time and waits
for rollover in the last two seconds of periods of ten seconds or longer.

In the web vault, save a Base32 secret or an `otpauth://totp/` URI in the
login's **TOTP seed** field. The login shows a rotating **Verification code**,
countdown and copy button. The defaults are SHA-1, six digits and 30 seconds.
Both clients also support SHA-256 and SHA-512, seven or eight digits and
periods of 1–86,400 seconds. Unsupported seeds such as HOTP remain editable
and do not produce a suggestion.

**Passkeys** support discoverable ES256 credentials with zero counters.
Registration requires macOS 15+ or iOS 18+. The provider checks exclusions,
saves a new encrypted login via `/api/vault/import`, reads it back and
checks the recovered public key before completing registration. A failed or
cancelled ceremony after upload can leave an unused vault item. The app
never deletes a server item automatically. The [original Chrome probe](PasskeyProbe/)
remains separate. The [Orumai Chrome extension](../../README.md#chrome-extension)
can fill sign-in forms. A Mac SSH agent is future work.

## Test

Run from the repository root.

```sh
(cd apps/apple && ORUMAI_TEST_WEBKIT=1 swift test)
bun --no-env-file scripts/bitwarden-e2e/apple-client.ts
```

Set `ORUMAI_TEST_WEBKIT=1` on a Mac with a graphical login to include
WebKit cookie tests in isolated, nonpersistent web views.

The integration test substitutes the OS approval and suggestion store. It
uses a temporary Worker, generated credentials and a new iPhone simulator
(install an iOS 18.4 or newer runtime). Mac registers a passkey and both
platforms sign distinct challenges. The test verifies both signatures with
the original public key. It also checks password filling, compares native
verification codes against the web generator and checks offline rejection,
refresh after a web write and session revocation. The script removes the
temporary simulator and test data.

For app-hosted tests, choose **OrumaiMobile** and a fresh simulator,
then **Product → Test**. The suite checks the shared group, removal of a
temporary legacy Keychain entry, WebKit account changes, the settings
sheet, background lock and cancellation of a Files export. For the optional
Face ID test, use a disposable Face ID simulator. Set **Device → Face ID →
Enrolled** in Device Hub and add `ORUMAI_TEST_FACE_ID=1` to the scheme’s
Test environment. Simulate **Authorized with Face ID** for enrollment
and again for retrieval. Remove the variable after testing.
