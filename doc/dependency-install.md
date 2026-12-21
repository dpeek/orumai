# Bun install scripts on macOS

Use `--ignore-scripts` by default for the tested macOS arm64 development setup
with this lockfile and optional dependencies enabled. Both installs served the
seeded local Worker, ran the workspace browser and desktop CLIs, and loaded the
macOS file-watcher addon. Workerd was the only dependency with an observed
install-time change. Its hook replaces a JavaScript CLI launcher with a direct
link to the same platform binary that the package already resolves at runtime.
Keep the scope of this recommendation to the macOS arm64 workflows exercised
below.

## Reproduce the comparison

The test ran on macOS 27.0.1 (build 26A434), `arm64`, with Bun 1.4.4
(`1.4.4+38afee6c8`) and Node.js `v26.15.1`. Both worktrees started at
`c713f5d96364392d0350f78b6c8e74efb686e6dc` with a clean Git status and no
`node_modules`. Each used its own initially empty `BUN_INSTALL_CACHE_DIR`.
`bun` on `PATH` pointed to the 1.4.4 executable for both installs and subsequent
checks.

```sh
bun --revision
sw_vers
uname -m
node --version

revision=c713f5d96364392d0350f78b6c8e74efb686e6dc
scratch=$(mktemp -d)
mkdir "$scratch/cache-current" "$scratch/cache-ignore"
git worktree add --detach "$scratch/current" "$revision"
git worktree add --detach "$scratch/ignore" "$revision"

(
  cd "$scratch/current" || exit
  export BUN_INSTALL_CACHE_DIR="$scratch/cache-current"
  shasum -a 256 bun.lock
  bun run orumai:setup
  result=$?
  shasum -a 256 bun.lock
  git diff --exit-code HEAD -- bun.lock
  exit "$result"
)
(
  cd "$scratch/ignore" || exit
  export BUN_INSTALL_CACHE_DIR="$scratch/cache-ignore"
  shasum -a 256 bun.lock
  bun --no-env-file install --frozen-lockfile --ignore-scripts
  result=$?
  shasum -a 256 bun.lock
  git diff --exit-code HEAD -- bun.lock
  exit "$result"
)
```

The setup script invokes `bun --no-env-file install --frozen-lockfile`. Both
installs exited `0` and reported 394 packages installed. In each worktree, Git
reported no lockfile diff, and the SHA-256 digest before and after installation was
`4caa0e5466d7380fded9fe2ecd045f1629c82a55053ba0d2405d16796db963bc`.

## Hook inventory

`rg -n 'hasInstallScript' bun.lock` identified eight lockfile entries covering
seven distinct package versions. `bun pm untrusted` reported the browser and
desktop postinstalls as blocked in both worktrees, and `bun pm default-trusted`
listed `workerd` among these packages. Installed manifests and files provided
evidence for which hooks actually ran. [Bun lifecycle script documentation](https://bun.com/docs/pm/lifecycle)

| Resolved package | Lockfile path or consumer | Current setup | With `--ignore-scripts` |
| --- | --- | --- | --- |
| `agent-browser@0.45.0` | `agent-browser` | `postinstall` blocked | Skipped |
| `agent-desktop@1.4.1` | `agent-desktop` | `postinstall` blocked | Skipped |
| `fsevents@2.3.3` | `fsevents` (Vite optional dependency) | No install hook in the published package | Same shipped native addon |
| `workerd@1.20260930.2` | `miniflare/workerd` | `postinstall` ran | Skipped |
| `workerd@1.20261001.1` | `@cloudflare/runtime-types/workerd` | `postinstall` ran | Skipped |
| `workerd@1.20261026.1` | `workerd` (Alchemy local runtime) | `postinstall` ran | Skipped |
| `workerd@1.20261208.1` | `@orumai/devtools/cf/@cloudflare/runtime-types/workerd` and `@orumai/devtools/cf/miniflare/workerd` | `postinstall` ran for the shared physical install | Skipped |

- **Workerd.** In the current setup, `file` and `stat` showed that each
  `workerd/bin/workerd` was an arm64 Mach-O executable hard-linked to the
  matching `@cloudflare/workerd-darwin-arm64` package's `bin/workerd`. With
  scripts disabled, all four command paths were Node launchers. Running each
  `bin/workerd --version` succeeded in both installs. Loading each `workerd`
  package through Node also resolved to the matching platform-package binary in
  both installs. Alchemy uses that module export to spawn the local runtime.
  The lockfile already pins the platform artifact for each version. The hook's
  npm and registry fallbacks for a missing optional dependency were untested.
- **Browser.** The pinned `@agent-browser/cli-darwin-arm64@0.45.0` supplies
  `bin/agent-browser`. The shipped JavaScript launcher can use it and relink the
  local executable on first invocation. Source inspection shows the blocked
  hook can pre-link the executable or download a release binary if the platform
  package is missing. That download fallback was untested.
- **Desktop.** The pinned `agent-desktop@1.4.1` tarball already contains
  `bin/agent-desktop-darwin-arm64`,
  `bin/agent-desktop-macos-helper-darwin-arm64`, and their checksum sidecars.
  The package launcher can select those files. Source inspection shows the
  blocked hook can materialize a helper at the canonical path, link the
  executable directly, or fetch a release archive when the packaged files are
  unavailable. The CLI reported using its Node launcher in both runs. The
  download fallback and native desktop interaction were untested.
- **FSEvents.** The lockfile marker is present, but the installed package has
  no `preinstall`, `install`, or `postinstall` script and ships no `binding.gyp`.
  Its manifest builds `fsevents.node` in `prepublishOnly`. The tarball already
  includes the universal native addon, and importing it under Node exposed
  `constants`, `getInfo`, and `watch` in both installs. File-change delivery was
  untested.

## Workflow checks

The Worker started from each worktree using the seeded runner stage and
separate local `ALCHEMY_HOME` and `XDG_STATE_HOME` directories. The probes were
loopback `GET` requests to `/api/health`. The workspace CLI checks requested
version and help output. They used the package binaries in each worktree.

```sh
bun run orumai:verify
# Run the current and ignore Workers on ports 47391 and 47392, respectively.
bun --no-env-file run dev --stage runner_seeded --port "$port"
packages/devtools/node_modules/.bin/agent-browser --version
packages/devtools/node_modules/.bin/agent-browser --help
packages/devtools/node_modules/.bin/agent-desktop --version
packages/devtools/node_modules/.bin/agent-desktop --help
```

| Check | Current setup | With `--ignore-scripts` |
| --- | --- | --- |
| `bun run orumai:verify` on the fresh install | Exit `1`. Format, types and lint passed. Vitest reported 1,261 passed, 3 failed and 10 skipped. | Same exit and counts. |
| `bun run orumai:verify` with a warm cache, run serially | Exit `0`. Format, types and lint passed. Vitest reported 1,264 passed and 10 skipped across 201 files. CLI, extension and web builds passed. | Same exit, counts and builds. |
| `GET /api/health` | HTTP `200` on `localhost:47391`, JSON `ok: true` | HTTP `200` on `localhost:47392`, JSON `ok: true` |
| Workspace `agent-browser` | `0.45.0`, version and help exited `0` | `0.45.0`, version and help exited `0` |
| Workspace `agent-desktop` | `1.4.1`, version and help exited `0` | `1.4.1`, version and help exited `0` |

The three initial failures in both runs were in
`packages/devtools/test/consumer.test.ts`. The fixture invokes Bun in a separate
environment that omits the runner's proxy variables. Its generated workspaces
need registry manifests beyond the frozen workspace install, and the registry
lookups failed with `DNSResolveFailed`. Verification stopped at the test step
before the workspace build. A disposable linked Void starter supplied the
starter dependencies, but the three consumer tests still failed on registry
lookups. Installing a packed DevTools copy into a second disposable fixture
filled the remaining cache entries. All three consumer tests then passed in
each worktree. Each fixture used its corresponding `BUN_INSTALL_CACHE_DIR`
and the runner's proxy. Neither comparison worktree was reinstalled. The
concurrent full-suite retries still reported test failures, mostly five-second
timeouts. The final verification commands ran one worktree at a time.

```sh
bun --no-env-file run oru init "$starter" --local --no-install
(cd "$starter" && bun --no-env-file install --ignore-scripts)
mkdir "$packed"
(
  cd packages/devtools || exit
  bun --no-env-file pm pack --ignore-scripts --filename "$packed/devtools.tgz"
)
(cd "$packed" && bun --no-env-file add --dev --prefer-offline --ignore-scripts ./devtools.tgz)
bun --bun vitest run packages/devtools/test/consumer.test.ts
bun run orumai:verify
```

The runner-managed browser independently returned a signed-in Tasks snapshot.
It uses the runner's browser executable, so the per-install evidence comes
from the workspace CLI probes. The two local Worker startups covered Alchemy's
runtime version. For the Miniflare and runtime-types versions, the explicit
checks covered native binary resolution and CLI execution. The smoke checks
did not cover an interactive desktop session, file-watch events, or deployment.

The tested workflows require the native artifacts above, all of which already
come from lockfile-pinned npm tarballs. They required no install hook and have
no artifact that needs vendoring. Preserve optional platform packages when
adopting the flag and repeat the comparison if the lockfile changes to a release
with different launcher behavior.
