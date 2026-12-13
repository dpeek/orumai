# Orumai DevTools

Use one development dependency to format, type-check, lint and test a Bun
project. The same commands work in a single package or across a workspace.
DevTools includes a TypeScript preset, Oxlint, Agent Browser and Agent Desktop.

## Get started

Use Bun 1.4.4 or later. The UI tools also need Node.js 22 or later.
From the directory containing your root `package.json`, run

```sh
bun add --dev --exact @orumai/devtools
bun run oru-dev commands --json
```

For a new TypeScript project, add a root `tsconfig.json`.

```json
{
  "extends": "@orumai/devtools/base.json"
}
```

For an existing project, keep your current TypeScript settings or extend the
preset and override individual options. Once the project has source files
and tests, run `bun run oru-dev verify`.

Commit the lockfile. Pin Bun separately because it supplies the formatter,
type checker and default test runner.

## Commands

This package installs the local `oru-dev` executable. Run these commands at
the project root. If you also have the Orumai CLI, you can use `oru` in
place of `bun run oru-dev` from any workspace in the project.

| Command                           | Default behaviour                                                               |
| --------------------------------- | ------------------------------------------------------------------------------- |
| `bun run oru-dev commands --json` | List available commands, versions, tool modes and the verification order        |
| `bun run oru-dev format`          | Apply formatting changes                                                        |
| `bun run oru-dev format --check`  | Report unformatted files without modifying them                                 |
| `bun run oru-dev check`           | Check the root TypeScript project                                               |
| `bun run oru-dev lint`            | Run Oxlint and fail on warnings                                                 |
| `bun run oru-dev test`            | Run Bun tests                                                                   |
| `bun run oru-dev verify`          | Check formatting, types, lint and tests in order, stopping at the first failure |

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
bun run oru-dev browser guide
bun run oru-dev browser skills get core
bun run oru-dev desktop guide
bun run oru-dev desktop skills get platform
```

For local web testing, set `APP_URL` to a running test server's URL.
Use an existing Chrome installation or run `bun run oru-dev browser install`
once to [install a test browser](https://agent-browser.dev/installation).

```sh
bun run oru-dev browser open "$APP_URL"
bun run oru-dev browser snapshot -i
bun run oru-dev browser close
```

Each checkout gets a separate browser session and desktop reference namespace.
[Agent Desktop](https://agent-browser.dev/desktop) operates on a shared OS
desktop. Use `bun run oru-dev desktop permissions` to inspect permissions.
DevTools does not grant them.

## Orumai runner

For projects using the Orumai runner, add these scripts to the root
`package.json`. The runner reads them before installing dependencies.

```json
{
  "scripts": {
    "orumai:setup": "bun --no-env-file install --frozen-lockfile",
    "orumai:verify": "oru-dev verify"
  }
}
```

In a managed task the runner supplies and closes the browser. Use the
existing session for testing. Browser commands require a runner-provided
bridge, and desktop control is unavailable. Both guides remain readable.

## Licence

Orumai DevTools is available under the [MIT licence](LICENSE). Its
dependencies retain their own licences.
