# Orumai DevTools

Use one development dependency to format, type-check, lint and test a Bun
project. The same commands work in a single package or across a workspace.
DevTools includes a TypeScript preset, Oxlint, Agent Browser and Agent Desktop.

## Start a project

Use Bun 1.4.4 or later. The Void starter requires Node.js 24.22+ on the
24.x line or Node.js 26.12+. The standalone UI tools require Node.js 22+.
Install `oru` once, then initialise a project.

```sh
bun add --global @orumai/devtools
oru init my-app
cd my-app
oru verify
bun run dev
```

To start without a global installation, run
`bunx --package @orumai/devtools oru init my-app`. Inside the project use
`bun run oru verify` and `bun run oru commands --json`.

`oru init [directory]` defaults to the current directory and runs
`bun install`. The CLI that runs `init` supplies the template. In this
checkout, new projects start with a private Bun workspace, a Void web app
in `apps/web` and a tested library in `packages/shared`. The root pins Bun
and one development dependency, `@orumai/devtools`. The web app owns
its Vite and Void dependencies. Use `--no-install` to review the files first.

When developing DevTools, run `oru init my-app --local` from the source CLI
to link that checkout as the new app's dependency. This allows testing
unreleased commands. Use a published version for a portable project.

## Run the Void app

`bun run dev` serves the page and its `/api/hello` route. `oru verify` runs
the standard checks and builds both the client and Worker. Use
`bun run preview` to test the production build locally. Commit `bun.lock`
and `apps/web/void.lock.json`.

## Private previews

Run `oru verify` first. Share only a dedicated review server or a build
prepared with review data. Both modes work without a Void platform.

```sh
oru preview feature --live --url http://127.0.0.1:5173 --allow reviewer@example.com --ttl 2h --json
oru preview feature --deploy --target work --ttl 24h --json
oru preview list --json
oru preview close <id>
oru preview clean
```

Creation returns `id`, `label`, `mode`, `url`, `protected`, `expiresAt` in UTC
and the hosted `target` when applicable. Include the URL, audience, ID and
expiry with review evidence. Every creation gets a fresh ID. The local
label stays out of the hostname. Lifetimes are whole minutes or hours
from `1m` through `168h`.

**Live** shares the entire loopback HTTP server via a protected
[Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/).
Install `cloudflared` 2026.9.2+ on macOS or Linux. Reviewers must enter
a PIN sent by email. Repeat `--allow` for more people or use
`--allow '*@example.com'` for an entire domain. Keep the local server
and machine running. The tunnel runs independently of the CLI, stops
at expiry (default two hours) and shuts down if its port stops listening.
Close it before reusing the port. Quick Tunnels do not support SSE.

**Deploy** sends a snapshot to [Cloudflare Worker Previews](https://developers.cloudflare.com/workers/previews/).
The starter config selects the built client and HTTP Worker. For other
projects give `--dir dist` for built assets, `--entry dist/worker.js` for
a built ES module, or both. Explicit paths replace both configured paths.
The entry must export a default fetch handler object or WorkerEntrypoint
class. Literal imports of .js and .mjs files under the entry directory,
`cloudflare:workers` and `node:async_hooks` are supported. The only
application binding is `ASSETS` when a directory is supplied. For apps
that depend on a database, WebSockets or other services, use a review
build with fixtures or choose live mode.

DevTools stages an isolated build, checks the parent Worker ID and tests
both preview URLs against the configured Access team and audience before
and after publishing. The Worker checks the signed Access assertion and
returns HTTP 410 on new requests after expiry (default 24 hours), even
with the developer's computer offline. Review the output for bundled
secrets and private data. The client directory is downloadable by
reviewers. Redirects, headers files and Vite metadata are skipped.

`list` reads this user's local records across projects under
`~/.oru/shares`. Hosted status is based on the recorded expiry.
`clean` removes stopped tunnels and expired deployments using the saved
profile and immutable IDs. Run it on the creating machine. Expiry blocks
access immediately, while deletion requires `clean` or `close`. Retry
failed deletions after restoring the relevant Cloudflare login.

### Configure a hosted target once per account

1. Sign in with a named Cloudflare CLI profile using `cf auth create work`.
   Create an empty, dedicated Worker named `oru-previews` with its
   production workers.dev URL disabled, preview URLs enabled and no
   domains, secrets, bindings or preview defaults. Inspect the Worker ID
   with `cf workers get oru-previews --profile work`.
2. Create a [self-hosted Access app for that Worker's previews](https://developers.cloudflare.com/workers/configuration/cloudflare-access/)
   using a `preview_worker` destination and the Worker ID. Allow only
   approved reviewers. Copy the application's audience tag and the team
   name before `.cloudflareaccess.com`.
3. Save the mapping in `~/.oru/preview-targets.json`. Use a separate key
   per account. Credentials remain with the Cloudflare CLI.

```json
{
  "work": {
    "profile": "work",
    "accountId": "<32 hex digits>",
    "workerId": "<32 hex digits>",
    "team": "<team name>",
    "aud": "<64 hex digits>"
  }
}
```

Set reusable defaults in `oru.config.ts` under `preview` with
`origin`, `allow` (a list), `target`, `assets` and `entry`. Runners may
supply `ORU_PREVIEW_URL`, `ORU_PREVIEW_ALLOW` (comma-separated) and
`ORU_PREVIEW_TARGET`. Live mode can also use `ORUMAI_SESSION_URL` as a
fallback. Flags take precedence. A project and environment that disagree
on the target require an explicit `--target`. Verification never shares
anything automatically.

## Optional team Void platform

Check `oru commands --json` for `deploy` and `preview`. Both use your app's
Void CLI. Use a platform with Cloudflare Access protection enabled by
default and install `cloudflared` for sign-in. Verify first, then choose
a private preview or a persistent deployment.

```sh
oru verify
oru preview feature-name --platform https://your-platform.example.com --ttl 24h
```

Each preview creates a separate private project for the page and API.
Use `oru preview list --platform https://your-platform.example.com` to check the projects recorded in `~/.oru/previews`
for this platform. Run `oru preview close <slug>` after review to delete
a preview and its data. The default lifetime is 24 hours. Set `--ttl`
to a whole number from `1h` through `168h`. Creating another preview or
running `oru preview clean --platform https://your-platform.example.com` removes expired projects. For regular cleanup,
schedule the command separately on the same machine and account.
Cleanup uses your current Void login. If that session expires, reconnect
from a terminal and retry. Previews build in a temporary copy of your app,
excluding local environment files and its deployment link. Shared workspace
dependencies are resolved from the checkout.

For a permanent project, choose an unused slug to create an app. An
existing slug can update a live app. After the first deployment the
project stays linked. Use `oru deploy` for later releases and a separate
checkout for a different permanent target.

```sh
oru deploy --project my-project --platform https://your-platform.example.com
```

All deployment and preview commands accept `--json` for automation. You
can use `VOID_API_URL` or the app's saved connection in place of
`--platform`. If you supply multiple destinations, they must match.
The CLI checks project protection and the signed-out redirect before
sending app code and again after deployment. Keep credentials out of
config and Git.

### Using the Void CLI directly

If the installed DevTools version lacks the deployment commands, use
the starter scripts from the workspace root.

```sh
bun run void connect --platform void
bun run void project list
bun run deploy --project my-project
bun run void project zero-trust status --project my-project
```

The scripts run in `apps/web`. The connection stays in the ignored
`.void/` directory. Deployment is manual. See the generated README for
details and the [Void deployment guide](https://void.cloud/guide/deployment).

## Add to an existing project

Run `oru init` next to the root `package.json`. It keeps existing scripts,
workspaces and dependency versions. It adds any missing DevTools dependency,
runner scripts and `tsconfig.json`. The sample app and library are only
created in a new workspace.

For manual setup, run `bun add --dev --exact @orumai/devtools`. To use the
shared compiler settings, extend the preset in your root `tsconfig.json`.

```json
{
  "extends": "@orumai/devtools/base.json"
}
```

## Commands

The global `oru` runs project commands with the version installed in the
nearest workspace that declares `@orumai/devtools` in `devDependencies`.
This works from a nested app or package. Run `bun run oru` from the root
to invoke the local executable directly.

| Command                               | Default behaviour                                                               |
| ------------------------------------- | ------------------------------------------------------------------------------- |
| `oru init [directory] [--no-install]` | Create a workspace or add DevTools to a project                                 |
| `oru commands --json`                 | List available commands, versions, tool modes and the verification order        |
| `oru format`                          | Apply formatting changes                                                        |
| `oru format --check`                  | Report unformatted files without modifying them                                 |
| `oru check`                           | Check the root TypeScript project                                               |
| `oru lint`                            | Run Oxlint and fail on warnings                                                 |
| `oru test`                            | Run Bun tests                                                                   |
| `oru verify`                          | Check formatting, types, lint and tests in order, stopping at the first failure |
| `oru deploy [--project slug]`         | Deploy a Void app to a persistent project                                       |
| `oru preview [label] --live`          | Share a loopback server with selected reviewers                                 |
| `oru preview [label] --deploy`        | Deploy an Access-protected Worker snapshot                                      |
| `oru preview list`                    | List live and hosted previews recorded on this machine                          |
| `oru preview close <id>`              | Stop a tunnel or remove one hosted preview                                      |
| `oru preview clean`                   | Remove expired or stopped previews                                              |

## Customise a project

The defaults work without a DevTools config. To override them, create
`oru.config.ts` at the root. This example uses existing `test:unit` and
`build` scripts from your root `package.json`.

```ts
import { defineConfig } from "@orumai/devtools";

export default defineConfig({
  files: ["apps/web", "packages/shared"],
  scripts: { test: "test:unit" },
  verify: { append: ["build"] },
});
```

- `files` scopes formatting and linting to project-relative paths. The default
  is the root. DevTools excludes `node_modules`, `dist` and `coverage`.
- `scripts` maps `check`, `lint` or `test` to an existing root script. The
  standalone command and verification both use that override.
- `verify.prepend` and `verify.append` accept ordered lists of root scripts.
  Select checks that leave tracked files unchanged. Avoid scripts that call
  back into the command they replace.
- `void` controls deployment discovery. DevTools looks for `void` in
  `dependencies` or `devDependencies` in `apps/web/package.json`, then in
  the root package. Set `void: { app: "apps/docs" }` to select a different
  app, `void: { app: "." }` for the root or `void: false` to disable it.
  When enabled, `oru commands --json` also includes `void.app` and
  `deploy`. Verification never deploys the app automatically.

Command discovery loads the project config. Keep it free of side effects and
stdout logging so agents can parse the JSON output.

## UI testing

Run the shared guides for the current session. The commands forward arguments
and standard input to the installed tools. UI tests run separately from
`verify`.

```sh
bun run oru browser guide
bun run oru browser skills get core
bun run oru desktop guide
bun run oru desktop skills get platform
```

For local web testing, set `APP_URL` to a running test server's URL.
Use an existing Chrome installation or run `bun run oru browser install`
once to [install a test browser](https://agent-browser.dev/installation).

```sh
bun run oru browser open "$APP_URL"
bun run oru browser snapshot -i
bun run oru browser close
```

Each checkout gets a separate browser session and desktop reference namespace.
[Agent Desktop](https://agent-browser.dev/desktop) operates on a shared OS
desktop. Use `bun run oru desktop permissions` to inspect permissions.
DevTools does not grant them.

## Orumai runner

`oru init` supplies these scripts in the root `package.json`. The runner
reads them before installing dependencies.

```json
{
  "scripts": {
    "orumai:setup": "bun --no-env-file install --frozen-lockfile",
    "orumai:verify": "oru verify"
  }
}
```

In a managed task the runner supplies and closes the browser. Use the
existing session for testing. Browser commands require a runner-provided
bridge, and desktop control is unavailable. Both guides remain readable.

## Licence

Orumai DevTools is available under the [MIT licence](LICENSE). Its
dependencies retain their own licences.
