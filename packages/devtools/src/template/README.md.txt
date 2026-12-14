# Void web app

Use Bun 1.4.4+ and Node.js 24.22+ on the 24.x line or 26.12+.
Run these commands from the workspace root.

```sh
bun install
bun run dev
```

Open the URL printed by Vite. The page in `apps/web` calls
`GET /api/hello`. Edit the route in `apps/web/routes/api/hello.ts` or
the greeting in `packages/shared/index.ts`.

Run `bun run oru verify` for formatting, type checking, lint, tests and
a production build of the client and Worker. Run `bun run preview` to
try the build locally. Commit `bun.lock` and
`apps/web/void.lock.json` with your code.

## Deploy to a team Void platform

Run `bun run oru commands --json` from the workspace root to check for
`deploy` and `preview`. Both commands use the app's own Void CLI.
Use a team platform that protects new apps with Cloudflare Access by
default. Install `cloudflared` and sign in when prompted. Get the API
URL from your team's Void welcome page.

Choose an unused project slug to create a new app. An existing slug can
update a live app. Verify your changes before deploying.

```sh
bun run oru verify
bun run oru deploy --project my-project --platform https://your-platform.example.com
```

An unlinked app requires `--project`. The first deployment saves the link
in the app's ignored `.void/` directory. Run `bun run oru deploy` to update it.
Use a separate checkout for a different permanent target. Keep credentials
out of config and Git.

### Disposable previews

Run `bun run oru verify` first. Each preview creates a new private Void
project with its own URL for the page and API. A repeated label creates
another preview. Share the URL with authorised reviewers. Use the
returned project slug in `bun run oru preview close <slug>` to remove the
project and its data.

```sh
bun run oru preview feature-name --platform https://your-platform.example.com --ttl 24h
bun run oru preview list
bun run oru preview clean
```

Set `--ttl` to a whole number of hours from `1h` through `168h` (default
`24h`). Expiry marks a preview for cleanup. The next preview creation
or `bun run oru preview clean` removes expired projects. For regular cleanup,
schedule that command separately on the same machine and account.
Records live in `~/.oru/previews`.

All deploy and preview commands accept `--json` for automation. You can
use `VOID_API_URL` or the app's saved connection in place of `--platform`.
If you supply multiple destinations, they must match. The CLI checks
project protection and the signed-out redirect before sending app code
and again after deployment.

### Using the Void CLI directly

If the installed DevTools version lacks the deployment commands, use
the starter scripts from the workspace root.

```sh
bun run void connect https://your-platform.example.com
bun run void project list
```

Confirm the platform and choose an unused project slug. Replace
`my-project` below and approve project creation when prompted.

```sh
bun run deploy --project my-project
bun run void project zero-trust status --project my-project
```

For a private app, check for `Effective: protected` before sharing its URL.
The Cloudflare runtime in `apps/web/void.config.ts` builds the Worker.
The deploy command targets your connected Void platform. Keep
`apps/web/.void/` and credentials local.

See the [Void deployment guide](https://void.cloud/guide/deployment).
