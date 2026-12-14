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

## Run and deploy the Void app

`bun run dev` serves the page and its `/api/hello` route. `oru verify` runs
the standard checks and builds both the client and Worker. Use
`bun run preview` to test the production build locally. Commit `bun.lock`
and `apps/web/void.lock.json`.

From the workspace root, connect to your team's platform and choose an
unused project name. Install `cloudflared` for Cloudflare Access sign-in.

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
