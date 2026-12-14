import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { readManifest } from "./project.ts";

export type Link = {
  slug: string;
  projectId: string;
  platformUrl: string;
};

export function originOf(value: string) {
  const url = URL.parse(value);
  if (
    !url ||
    url.protocol !== "https:" ||
    ![url.origin, url.origin + "/"].includes(value)
  )
    throw new Error(
      "Use a bare HTTPS platform URL without credentials, path or query.",
    );
  return url.origin;
}

export function connection(dir: string) {
  const path = join(dir, ".void", "project.json");
  if (!existsSync(path)) return;
  const data = JSON.parse(readFileSync(path, "utf8"));
  if (data.platform && data.platform !== "void")
    throw new Error(
      "This app has a different deployment target. Use a separate checkout.",
    );
  if (!data.slug && !data.projectId)
    return data.platformUrl
      ? { platformUrl: originOf(data.platformUrl) }
      : undefined;
  if (
    !data.platformUrl ||
    typeof data.slug !== "string" ||
    !/^proj_[a-z0-9]+$/.test(data.projectId)
  )
    throw new Error("Incomplete Void link. Check .void/project.json.");
  return {
    platformUrl: originOf(data.platformUrl),
    slug: data.slug as string,
    projectId: data.projectId as string,
  };
}

export function checkLink(dir: string, origin: string, slug: string): Link {
  const link = connection(dir);
  if (!link?.projectId || link.platformUrl !== origin || link.slug !== slug)
    throw new Error(
      "The Void project link does not match the requested destination.",
    );
  return { platformUrl: origin, slug, projectId: link.projectId };
}

export type Project = { slug: string; role: string; url: string };

// Void 1.14 has no JSON form of project list. Reject unrecognized output before writing.
export function projects(output: string): Project[] {
  const text = stripVTControlCharacters(output);
  if (/^\s*No projects found\.\s*$/m.test(text)) return [];
  const rows = [];
  for (const line of text.split("\n")) {
    const row = line.match(
      /^\s*│?\s*([a-z0-9-]+)\s+(\S+)\s+\S+\s+(https:\/\/\S+)\s*$/,
    );
    if (row)
      rows.push({ slug: row[1]!, role: row[2]!, url: originOf(row[3]!) });
  }
  const count = text.match(/^\s*(\d+) projects?\s*$/m);
  if (
    !count ||
    Number(count[1]) !== rows.length ||
    new Set(rows.map((row) => row.slug)).size !== rows.length
  )
    throw new Error(
      "Could not verify Void project list. Check the installed Void CLI version.",
    );
  return rows;
}

export function requireProtection(status: unknown, projectId: string) {
  const state = status as {
    available?: boolean;
    platformStatus?: string;
    protectNewProjects?: boolean;
    project?: {
      project_id: string;
      state: string;
      desired_protected: boolean;
      effective_protected: boolean;
      last_error?: string;
    };
  };
  const p = state?.project;
  if (
    !state?.available ||
    state.platformStatus !== "ready" ||
    state.protectNewProjects !== true ||
    p?.project_id !== projectId ||
    p?.state !== "protected" ||
    p.desired_protected !== true ||
    p.effective_protected !== true ||
    p.last_error
  )
    throw new Error(
      "Void could not verify private access for this project. Check project zero-trust status.",
    );
}

// No cookies or authorization are sent, including on redirects.
export async function probeAccess(url: string) {
  const res = await fetch(url, {
    redirect: "manual",
    signal: AbortSignal.timeout(15000),
  });
  await res.body?.cancel();
  const login = URL.parse(res.headers.get("location") ?? "");
  if (
    res.status !== 302 ||
    login?.protocol !== "https:" ||
    !/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(login.hostname) ||
    login.pathname !== "/cdn-cgi/access/login/" + new URL(url).hostname
  )
    throw new Error("Expected a Cloudflare Access login redirect for " + url);
}

// Resolve once against the app. Scratch directories must use the same trusted
// executable, never a global Void binary or an implicit package download.
function executable(app: string) {
  let dir = resolve(app);
  while (true) {
    const pkg = join(dir, "node_modules/void/package.json");
    if (existsSync(pkg)) {
      const bin = readManifest(pkg)?.bin?.void;
      if (typeof bin === "string" && bin)
        return realpathSync(resolve(dirname(pkg), bin));
    }
    if (dirname(dir) === dir || existsSync(join(dir, ".git"))) break;
    dir = dirname(dir);
  }
  throw new Error("Install Void in the app with bun install first.");
}

export function voidClient(app: string, origin: string) {
  const bin = executable(app);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    VOID_API_URL: origin,
    NO_COLOR: "1",
  };
  delete env.VOID_PROJECT;
  delete env.VOID_PROXY_URL;
  const run = (cwd: string, args: string[], interactive = false) => {
    const proc = spawnSync("node", [bin, ...args], {
      cwd,
      env,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      stdio: interactive ? ["inherit", 2, 2] : ["ignore", "pipe", "pipe"],
    });
    if (proc.error) throw proc.error;
    if (proc.status !== 0) {
      const detail = stripVTControlCharacters(proc.stderr || proc.stdout || "")
        .replace(/(https?:\/\/[^\s?]+)\?\S+/g, "$1")
        .trim()
        .slice(-800);
      throw new Error("void " + args[0] + " failed. " + detail);
    }
    return stripVTControlCharacters(proc.stdout ?? "");
  };
  return {
    connect: (cwd: string) => run(cwd, ["connect", origin], true),
    list: (cwd: string) => projects(run(cwd, ["project", "list"])),
    link(cwd: string, slug: string) {
      run(cwd, ["project", "link", slug]);
      return checkLink(cwd, origin, slug);
    },
    stage(cwd: string, slug: string) {
      run(cwd, [
        "deploy",
        "--platform",
        "void",
        "--project",
        slug,
        "--dir",
        "site",
      ]);
      return checkLink(cwd, origin, slug);
    },
    publish(cwd: string, link: Link) {
      if (checkLink(cwd, origin, link.slug).projectId !== link.projectId)
        throw new Error("Project identity changed before deployment.");
      run(cwd, ["deploy", "--platform", "void"]);
    },
    async verify(cwd: string, link: Link, project: Project) {
      const raw = run(cwd, [
        "project",
        "zero-trust",
        "status",
        "--project",
        link.slug,
        "--json",
      ]);
      requireProtection(JSON.parse(raw), link.projectId);
      await probeAccess(project.url);
    },
    // Void uses the linked immutable ID only when no positional slug is given.
    remove: (cwd: string) => run(cwd, ["project", "delete", "--force"]),
  };
}
