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

## Deploy to a team Void platform

Check `oru commands --json` for `deploy` and `preview`. Both use your app's
Void CLI. Use a platform with Cloudflare Access protection enabled by
default and install `cloudflared` for sign-in. Verify first, then choose
a private preview or a persistent deployment.

```sh
oru verify
oru preview feature-name --platform https://your-platform.example.com --ttl 24h
```

Each preview creates a separate private project for the page and API.
Use `oru preview list` to check the projects recorded in `~/.oru/previews`
for this platform. Run `oru preview close <slug>` after review to delete
a preview and its data. The default lifetime is 24 hours. Set `--ttl`
to a whole number from `1h` through `168h`. Creating another preview or
running `oru preview clean` removes expired projects. For regular cleanup,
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
| `oru preview [label] [--ttl 24h]`     | Create a private Void preview with its own project and expiry                   |
| `oru preview list`                    | List previews recorded locally for the platform                                 |
| `oru preview close <slug>`            | Remove one preview and its data                                                 |
| `oru preview clean`                   | Remove expired previews                                                         |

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
  When enabled, `oru commands --json` includes `void.app` and the two
  commands. Verification never deploys the app automatically.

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
