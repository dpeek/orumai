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

## Private previews

Run `bun run oru verify` first. Share only a dedicated review server or a build
prepared with review data. Both modes work without a Void platform.

```sh
bun run oru preview feature --live --url http://127.0.0.1:5173 --allow reviewer@example.com --ttl 2h --json
bun run oru preview feature --deploy --target work --ttl 24h --json
bun run oru preview list --json
bun run oru preview close <id>
bun run oru preview clean
```

Creation returns `id`, `label`, `mode`, `url`, `protected`, `expiresAt` in UTC
and the hosted `target` when applicable. Include the URL, audience, ID and
expiry with review evidence. Every creation gets a fresh ID. The local
label stays out of the hostname. Lifetimes are whole minutes or hours
from `1m` through `168h`.

Live mode requires cloudflared 2026.9.2+ and a running review server.
Use the actual loopback address. Reviewers receive a PIN by email.
For hosted review, the generated config selects the client and API
Worker built during verification. Configure your named Cloudflare Access
target once as described in the [DevTools guide](https://www.npmjs.com/package/@orumai/devtools#private-previews).
For applications that need additional bindings, prepare fixtures or use
live mode. Hosted previews expire even if the developer's computer is
offline. Run `bun run oru preview clean` on the original machine to
delete expired deployments.

## Optional team Void platform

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
bun run oru preview list --platform https://your-platform.example.com
bun run oru preview clean --platform https://your-platform.example.com
```

Set `--ttl` to a whole number of hours from `1h` through `168h` (default
`24h`). Expiry marks a preview for cleanup. The next preview creation
or `bun run oru preview clean --platform https://your-platform.example.com` removes expired projects. For regular cleanup,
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
