# Orumai

- Bun workspace. Use Bun 1.4.4+ and `bun install` at the root. CLI, web, and extension live in `apps/`. Shared runtime-neutral code lives in `packages/core`; shared Foldkit UI lives in `packages/ui`.
- Verify with `bun check` and `bun run test` (Vitest on Bun with `@effect/vitest`). `bun run verify` also formats files. Use `bun run build` to check app builds.
- Use `agent-browser` to verify the local web UI. In runner tasks, use the signed-in `"$ORUMAI_BROWSER"` with `"$ORUMAI_SESSION_URL"`. Read `"$ORUMAI_SESSION_ENV_FILE"` inside a helper process if you need to sign in again. From a local checkout, `bun run dev` starts a seeded workspace with the [shared local login](README.md#getting-started), and `bun run agent-browser` drives the browser. Use `skills list` to discover bundled skills and `skills get core` to read the usage guide.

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
- Production is the `OneApp/production` stage at `https://orumai.app`. The task runner deploys verified published commits. Use `oru runner --deploy-main` from an Orumai checkout to verify and deploy the current `origin/main` manually with the runner stopped. The web workspace's `dev` script serves the frontend only.
- Inspect production logs and traces under the `orumai` Worker in Cloudflare Observability.
