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

Use the API URL on your team's Void welcome page. For Cloudflare Access,
install `cloudflared` and sign in through the browser when prompted.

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
