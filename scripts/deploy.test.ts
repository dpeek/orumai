import { expect, it } from "@effect/vitest";
import { chmod, copyFile, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("./", import.meta.url));

it.each([0, 7])("isolates the manual web build (exit %i)", async (buildExit) => {
  const root = await mkdtemp(join(tmpdir(), "orumai-manual-deploy-"));
  const scripts = join(root, "scripts");
  const web = join(root, "apps", "web");
  const bin = join(root, "node_modules", ".bin");
  const alchemyStub = join(bin, "alchemy");
  const token = "synthetic-cloudflare-token";
  const stage = "manual-fixture";
  try {
    await mkdir(scripts);
    await copyFile(join(source, "deploy.ts"), join(scripts, "deploy.ts"));
    await symlink(
      join(source, "cloudflare-env.ts"),
      join(scripts, "cloudflare-env.ts"),
    );
    await symlink(join(source, "task-runner"), join(scripts, "task-runner"));
    await Bun.write(
      join(root, "package.json"),
      JSON.stringify({
        workspaces: ["apps/*"],
        scripts: { deploy: "bun scripts/deploy.ts" },
      }),
    );
    await Bun.write(
      join(web, "package.json"),
      JSON.stringify({
        name: "@orumai/web",
        scripts: { build: "bun ./build.ts" },
      }),
    );
    await Bun.write(join(root, ".env"), "ROOT_FIXTURE_SENTINEL=root\n");
    await Bun.write(join(web, ".env"), "WEB_FIXTURE_SENTINEL=web\n");
    await Bun.write(
      join(web, "build.ts"),
      `await Bun.write("build-observation.json", JSON.stringify({
        hasPath: Boolean(process.env.PATH),
        hasToken: process.env.CLOUDFLARE_API_TOKEN !== undefined,
        hasParentSentinel: process.env.PARENT_FIXTURE_SENTINEL !== undefined,
        hasRootSentinel: process.env.ROOT_FIXTURE_SENTINEL !== undefined,
        hasWebSentinel: process.env.WEB_FIXTURE_SENTINEL !== undefined,
      }));
      process.exitCode = ${buildExit};`,
    );
    await Bun.write(
      alchemyStub,
      `#!/usr/bin/env bun
      await Bun.write("alchemy-observation.json", JSON.stringify({
        hasExpectedToken: process.env.CLOUDFLARE_API_TOKEN === ${JSON.stringify(token)},
        hasRootSentinel: process.env.ROOT_FIXTURE_SENTINEL === "root",
        args: process.argv.slice(2),
      }));`,
    );
    await chmod(alchemyStub, 0o755);

    const deploy = Bun.spawnSync(
      [process.execPath, "run", "deploy", "--stage", stage],
      {
        cwd: root,
        env: {
          PATH: [bin, dirname(process.execPath), "/usr/bin", "/bin"].join(
            delimiter,
          ),
          HOME: root,
          ALCHEMY_HOME: join(root, ".alchemy"),
          CLOUDFLARE_ACCOUNT_ID: "synthetic-account",
          CLOUDFLARE_API_TOKEN: token,
          PARENT_FIXTURE_SENTINEL: "parent",
        },
      },
    );
    expect(deploy.exitCode, deploy.stderr.toString()).toBe(buildExit);
    expect(await Bun.file(join(web, "build-observation.json")).json()).toEqual({
      hasPath: true,
      hasToken: false,
      hasParentSentinel: false,
      hasRootSentinel: false,
      hasWebSentinel: false,
    });
    const alchemy = Bun.file(join(root, "alchemy-observation.json"));
    if (buildExit === 0) {
      expect(await alchemy.json()).toEqual({
        hasExpectedToken: true,
        hasRootSentinel: true,
        args: ["deploy", "--stage", stage],
      });
    } else {
      expect(await alchemy.exists()).toBe(false);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
