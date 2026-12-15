import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stageBundle } from "./preview-bundle.ts";

const worker = "oru-previews";
export type Target = {
  profile: string;
  accountId: string;
  workerId: string;
  team: string;
  aud: string;
};

export function checkTarget(value: Target) {
  if (
    !value ||
    !/^[\w][\w-]{0,62}$/.test(value.profile ?? "") ||
    !/^[a-z0-9][a-z0-9-]{0,62}$/.test(value.team ?? "") ||
    ![value.accountId, value.workerId].every((id) =>
      /^[a-f0-9]{32}$/.test(id ?? ""),
    ) ||
    !/^[a-f0-9]{64}$/.test(value.aud ?? "")
  )
    throw new Error("Invalid target in ~/.oru/preview-targets.json.");
  const { profile, accountId, workerId, team, aud } = value;
  return { profile, accountId, workerId, team, aud };
}

export function loadTarget(name: string) {
  const path = join(homedir(), ".oru", "preview-targets.json");
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(name))
    throw new Error("Select a named preview destination with --target.");
  let targets;
  try {
    targets = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error("Configure " + path + " before deploying previews.");
  }
  if (!targets || !Object.hasOwn(targets, name))
    throw new Error("Unknown preview target " + name + " in " + path);
  return checkTarget(targets[name]);
}

// Only the packaged CLI and selected local cf login may supply credentials.
// No project config, .env, hooks or implicit default account in the staging cwd.
async function cloudflare(target: Target, cwd: string, args: string[]) {
  const cli = join(
    dirname(fileURLToPath(import.meta.resolve("cf/package.json"))),
    "bin",
    "cf",
  );
  const { HOME, PATH, USER, XDG_CONFIG_HOME, TMPDIR } = process.env;
  const proc = Bun.spawn(["node", cli, ...args, "--profile", target.profile], {
    cwd,
    env: {
      HOME,
      PATH,
      USER,
      XDG_CONFIG_HOME,
      TMPDIR,
      CI: "1",
      NO_COLOR: "1",
      CLOUDFLARE_ACCOUNT_ID: target.accountId,
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [status, out, err] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  if (status !== 0)
    throw new Error(
      "cf " +
        args.slice(0, 2).join(" ") +
        " failed for profile " +
        target.profile +
        ". " +
        (err || out).trim().slice(-900),
    );
  return out;
}

export async function checkLogin(
  url: string,
  target: Target,
  request: (url: string, init: RequestInit) => Promise<Response> = fetch,
) {
  const response = await request(url, {
    redirect: "manual",
    credentials: "omit",
    signal: AbortSignal.timeout(12000),
  });
  await response.body?.cancel();
  const login = URL.parse(response.headers.get("location") ?? "");
  if (
    response.status !== 302 ||
    login?.origin !== "https://" + target.team + ".cloudflareaccess.com" ||
    login.pathname !== "/cdn-cgi/access/login/" + new URL(url).hostname ||
    login.searchParams.get("kid") !== target.aud
  )
    throw new Error(
      "Expected the configured Cloudflare Access login at " + url,
    );
}

export function previewUrls(
  output: string,
  name: string,
  suffix: string,
  expectedId?: string,
) {
  const result = JSON.parse(output);
  const id = result.preview_id;
  const url = "https://" + name + suffix;
  if (
    result.type !== "preview" ||
    result.version !== 1 ||
    result.preview_name !== name ||
    !/^[0-9a-f]{32}$/.test(id) ||
    (expectedId && id !== expectedId) ||
    !Array.isArray(result.preview_urls) ||
    result.preview_urls.length !== 1 ||
    result.preview_urls[0] !== url ||
    !Array.isArray(result.deployment_urls) ||
    result.deployment_urls.length !== 1 ||
    !/^[a-f0-9]{8}$/.test(result.deployment_id?.slice(0, 8) ?? "") ||
    result.deployment_urls[0] !==
      "https://" + result.deployment_id.slice(0, 8) + suffix
  )
    throw new Error("Unexpected Cloudflare preview identity or aliases.");
  return {
    id: id as string,
    url,
    immutable: result.deployment_urls[0] as string,
  };
}

export async function deleteHosted(
  target: Target,
  previewId: string,
  cf = cloudflare,
) {
  checkTarget(target);
  if (!/^[a-f0-9]{32}$/.test(previewId))
    throw new Error("Invalid Cloudflare preview ID.");
  using dir = mkdtempDisposableSync(join(tmpdir(), "oru-close-"));
  try {
    await cf(target, dir.path, [
      "previews",
      "delete",
      previewId,
      "--worker",
      target.workerId,
      "--force",
    ]);
  } catch (error) {
    // Cloudflare may already have evicted the preview, or a remote cleaner removed it.
    if (!(
      error instanceof Error &&
      error.message.includes("[10025] Preview not found.")
    ))
      throw error;
  }
}

export async function startHosted(
  target: Target,
  name: string,
  bundle: { assets?: string; entry?: string; expiresAt: string },
  save: (remoteId: string, url: string) => void,
  cf = cloudflare,
  verify = checkLogin,
) {
  if (!bundle.assets && !bundle.entry)
    throw new Error("Choose a built preview with --dir or --entry.");
  using probe = mkdtempDisposableSync(join(tmpdir(), "oru-probe-"));
  using app = mkdtempDisposableSync(join(tmpdir(), "oru-app-"));
  const { accountId, team, aud } = checkTarget(target);
  const common = { worker, accountId, expiresAt: bundle.expiresAt };
  stageBundle(app.path, { ...common, ...bundle, access: { team, aud } });
  stageBundle(probe.path, common);
  const parent = JSON.parse(
    await cf(target, probe.path, ["workers", "get", worker]),
  );
  const suffix = parent.subdomain?.preview_url_suffix;
  if (
    parent.id !== target.workerId ||
    parent.name !== worker ||
    parent.subdomain?.enabled !== false ||
    parent.subdomain?.previews_enabled !== true ||
    !/^-oru-previews\.[a-z0-9-]+\.workers\.dev$/.test(suffix)
  )
    throw new Error(
      "Expected a dedicated oru-previews Worker with only preview URLs enabled.",
    );

  const publish = (cwd: string) =>
    cf(target, cwd, [
      "previews",
      "deploy",
      "--prebuilt",
      "--preview-name",
      name,
    ]);
  const check = async (urls: { url: string; immutable: string }) => {
    await Promise.all([
      verify(urls.url, target),
      verify(urls.immutable, target),
    ]);
  };
  // Save the opaque Cloudflare ID before checking routes or uploading user content.
  // Cleanup always uses that ID, never a reassignable name or a production command.
  const first = await publish(probe.path);
  const result = JSON.parse(first);
  if (
    result.preview_name === name &&
    /^[a-f0-9]{32}$/.test(result.preview_id)
  ) {
    try {
      save(result.preview_id, "https://" + name + suffix);
    } catch (error) {
      // No local record to retry from if the disk filled between validation and staging.
      await deleteHosted(target, result.preview_id, cf);
      throw error;
    }
  }
  const staged = previewUrls(first, name, suffix);
  await check(staged);
  if (Date.now() >= Date.parse(bundle.expiresAt))
    throw new Error("Preview expired before upload.");
  const published = previewUrls(
    await publish(app.path),
    name,
    suffix,
    staged.id,
  );
  await check(published);
  if (Date.now() >= Date.parse(bundle.expiresAt))
    throw new Error("Preview expired during upload.");
  return published.url;
}
