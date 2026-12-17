# Orumai

- Bun workspace. Use Bun 1.4.4+ and `bun install` at the root. CLI, web, and extension live in `apps/`. Shared runtime-neutral code lives in `packages/core`; shared Foldkit UI lives in `packages/ui`.
- Use `oru commands --json` for [DevTools](packages/devtools/README.md) discovery. From the root, `bun run oru commands --json` also works without a global CLI. Run `oru verify` or `bun run orumai:verify` for the runner's checks. Formatting and linting currently cover the paths in `oru.config.ts`. Type checks, Vitest and app builds cover the full workspace. The older `bun run verify` writes formatting changes.
- For web UI tasks, run `oru browser guide` (or `bun --no-env-file run oru browser guide`) and verify the affected flow. `oru browser snapshot -i` uses the runner's signed-in browser when available. Use `"$ORUMAI_SESSION_URL"` for the fixture and read `"$ORUMAI_SESSION_ENV_FILE"` only inside a helper if reauthentication is necessary. Locally, `bun run dev` starts a seeded workspace with the [shared local login](README.md#getting-started). For local native app testing, start with `oru desktop guide`.

## Runner operations

- Use `oru runner status` to inspect the shared runner. During testing, do not start, stop, restart, kill or remove locks from the machine runner unless the user explicitly asks. This includes `oru runner`, `oru runner start`, `oru runner restart`, `oru runner --once` and `bun run tasks:runner`.
- Test lifecycle changes with temporary `XDG_STATE_HOME` and `XDG_CONFIG_HOME`, a loopback fixture queue, and a fake runner token. Never claim live work or deploy to test the runner.

## Task and backlog management

Use the Orumai MCP (sometimes registered as `oneapp`) for project tasks. Use
`list_tasks` with `status: "not-started"` to view the backlog, `create_task` to add
an item, and `get_task` followed by `update_task` with the current revision to edit
one. See [MCP setup](README.md#mcp) for access.

## Library references

Use `bun.lock` for resolved versions. Verify APIs against installed source before relying on upstream examples.

- **Crease UI and StyleX**. Follow [Components and style system](packages/ui/STYLE_SYSTEM.md) for shared controls, typed tokens, and theme guidance.
- **Effect 4**. Start with `node_modules/effect/AGENTS.md`. Search `node_modules/effect/ai-docs` for examples and `node_modules/effect/src` for APIs.
- **Alchemy 2 beta**. `alchemy.run.ts` defines the Cloudflare Worker, D1 bindings, and owner provisioning. Read `node_modules/alchemy/src` and `node_modules/@alchemy.run/cloudflare/src`. Browse <https://alchemy.run/llms.txt> for upstream examples.
- **Yielded Auth beta**. Start with `apps/web/src/auth-contract.ts` and `apps/web/src/server/{auth,database,worker}.ts`. Installed source lives under `apps/web/node_modules/@yielded/{auth,auth-persistence-drizzle}/src`. See <https://yielded.dev/auth/guide/examples/> for upstream examples.

## Schema and deployment

- `apps/web/src/server/schema.ts` is the Drizzle schema entry point. Use `bun run db:generate` after schema changes and review the generated SQL.
- Production is the `OneApp/production` stage at `https://orumai.app`. The task runner deploys verified published commits. Use `oru runner --deploy-main` from an Orumai checkout to verify and deploy the current `origin/main` manually. The command uses the active runner when available and otherwise takes the runner lock for one foreground deployment. The web workspace's `dev` script serves the frontend only.
- Inspect production logs and traces under the `orumai` Worker in Cloudflare Observability.
