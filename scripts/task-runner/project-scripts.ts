import { Schema } from "effect";
import { join } from "node:path";

const setup = "orumai:setup";
const verify = "orumai:verify";
const deploy = "orumai:deploy";
const session = "orumai:session";
type Script = typeof setup | typeof verify | typeof deploy | typeof session;

const Manifest = Schema.Struct({
  scripts: Schema.Struct({
    [setup]: Schema.optionalKey(Schema.NonEmptyString),
    [verify]: Schema.NonEmptyString,
    [deploy]: Schema.optionalKey(Schema.NonEmptyString),
    [session]: Schema.optionalKey(Schema.NonEmptyString),
  }),
});

export async function projectScripts(repo: string) {
  const manifest = await Bun.file(join(repo, "package.json"))
    .json()
    .catch(() => {
      throw new Error("The project needs a readable package.json.");
    });
  return scriptsFromManifest(manifest);
}

export function scriptsFromManifest(manifest: unknown) {
  if (!Schema.is(Manifest)(manifest))
    throw new Error(
      "Define orumai:verify and, optionally, orumai:setup in package.json.",
    );
  return {
    setup: manifest.scripts[setup] ? setup : undefined,
    verify,
    deploy: manifest.scripts[deploy] ? deploy : undefined,
    session: manifest.scripts[session] ? session : undefined,
  } as const;
}

export function requireDeployScript(
  scripts: Awaited<ReturnType<typeof projectScripts>>,
) {
  if (!scripts.deploy)
    throw new Error(
      "Define orumai:deploy in package.json to enable project deployment.",
    );
  return scripts.deploy;
}

export const projectScriptArgs = (script: Script) =>
  ["--no-env-file", "run", script] as const;
