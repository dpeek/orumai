import { expect, it, vi } from "@effect/vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import {
  destination,
  closePreview,
  previewWorkspace,
  ttlHours,
} from "../src/void.ts";
import {
  projects,
  requireProtection,
  originOf,
  probeAccess,
  voidClient,
} from "../src/void-client.ts";
import { previewStore } from "../src/previews.ts";

const origin = "https://void.example.org";
const slug = "oru-pv-hello-0123456789ab";
const projectId = "proj_1234";
const url = "https://" + slug + ".void.example.org";
const link = { platformUrl: origin, slug, projectId };
const record = {
  origin,
  slug,
  projectId,
  expiresAt: "2027-01-01T00:00:00.000Z",
};

it("rejects ambiguous credentials, links and destinations", () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "oru-app-"));
  expect(() => destination(temp.path, undefined, {})).toThrow("Supply");
  expect(() => destination(temp.path, origin, { VOID_TOKEN: "test" })).toThrow(
    "VOID_API_URL",
  );
  expect(() =>
    destination(temp.path, origin, {
      VOID_API_URL: "https://other.example.org",
    }),
  ).toThrow("conflicts");
  for (const v of [
    "http://host",
    "https://user@host",
    "https://host/path",
    "https://host?q=1",
    "https://host/#id",
  ])
    expect(() => originOf(v)).toThrow();
  mkdirSync(join(temp.path, ".void"));
  const file = join(temp.path, ".void/project.json");
  writeFileSync(file, JSON.stringify(link));
  expect(destination(temp.path, undefined, {})).toEqual({
    origin,
    saved: link,
  });
  expect(() => destination(temp.path, "https://else.example.org", {})).toThrow(
    "conflicts",
  );
  writeFileSync(file, JSON.stringify({ platform: "cloudflare" }));
  expect(() => destination(temp.path, origin, {})).toThrow("target");
});

it("requires a complete, unambiguous project list", () => {
  const text = "│  " + slug + "  owner   void  " + url + "\n1 project\n";
  expect(projects(text)).toEqual([{ slug, role: "owner", url }]);
  expect(projects("\nNo projects found.\n")).toEqual([]);
  expect(() => projects("unavailable")).toThrow();
  expect(() => projects(text.replace("1 project", "2 projects"))).toThrow();
  expect(() => projects(text.replace("https", "http"))).toThrow();
});

it("only accepts a ready protected project with the expected ID", () => {
  const project = {
    project_id: projectId,
    state: "protected",
    desired_protected: true,
    effective_protected: true,
  };
  const status = {
    available: true,
    platformStatus: "ready",
    protectNewProjects: true,
    project,
  };
  requireProtection(status, projectId);
  for (const change of [
    { project_id: "proj_new" },
    { state: "pending" },
    { effective_protected: false },
    { desired_protected: false },
    { last_error: "failed" },
  ])
    expect(() =>
      requireProtection(
        { ...status, project: { ...project, ...change } },
        projectId,
      ),
    ).toThrow();
  expect(() =>
    requireProtection({ ...status, protectNewProjects: false }, projectId),
  ).toThrow();
});

it("validates the signed-out Access redirect without following it", async () => {
  const location =
    "https://team.cloudflareaccess.com/cdn-cgi/access/login/" +
    new URL(url).hostname;
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.redirect(location, 302))
    .mockResolvedValueOnce(new Response("unprotected"))
    .mockResolvedValueOnce(Response.redirect(location + "-other", 302));
  vi.stubGlobal("fetch", request);
  try {
    await probeAccess(url);
    expect(request).toHaveBeenCalledWith(url, {
      redirect: "manual",
      signal: expect.any(AbortSignal),
    });
    await expect(probeAccess(url)).rejects.toThrow("redirect");
    await expect(probeAccess(url)).rejects.toThrow("redirect");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("permits only bounded whole-hour expiry", () => {
  expect(ttlHours("1h")).toBe(1);
  expect(ttlHours("168h")).toBe(168);
  for (const ttl of ["0h", "1d", "-1h", "169h", "1.2h", "3600", ""])
    expect(() => ttlHours(ttl)).toThrow();
});

it("deletes only a recorded preview owned by this account, retaining failed cleanups", () => {
  using temp = mkdtempDisposableSync(join(tmpdir(), "oru-close-"));
  const store = previewStore(temp.path);
  store.save(record);
  const project = { slug, role: "owner", url };
  const remove = vi.fn();
  const client = {
    list: () => [project],
    link: () => link,
    remove,
  } as unknown as ReturnType<typeof voidClient>;
  expect(() =>
    closePreview(
      { ...client, list: () => [{ ...project, role: "reader" }] },
      store,
      record,
    ),
  ).toThrow("ownership");
  expect(() =>
    closePreview(
      { ...client, link: () => ({ ...link, projectId: "proj_other" }) },
      store,
      record,
    ),
  ).toThrow("identity");
  expect(() =>
    closePreview(
      {
        ...client,
        link: () => ({ ...link, platformUrl: "https://other.example.org" }),
      },
      store,
      record,
    ),
  ).toThrow("identity");
  expect(remove).not.toHaveBeenCalled();
  expect(() =>
    closePreview(
      {
        ...client,
        remove: () => {
          throw new Error("offline");
        },
      },
      store,
      record,
    ),
  ).toThrow("offline");
  expect(store.list(origin)).toEqual([record]);
  closePreview(client, store, record);
  expect(remove).toHaveBeenCalledTimes(1);
  expect(store.list(origin)).toEqual([]);
});

it("copies app sources with the preview link only and leaves the original link alone", () => {
  using temp = mkdtempDisposableSync(join(process.cwd(), "oru-test-"));
  using scratch = mkdtempDisposableSync(join(tmpdir(), "oru-work-"));
  const app = join(temp.path, "apps/web");
  mkdirSync(join(app, ".void"), { recursive: true });
  const production = join(app, ".void/project.json");
  writeFileSync(production, "original");
  writeFileSync(join(app, ".dev.vars"), "local");
  writeFileSync(join(app, ".env.local"), "local");
  writeFileSync(join(app, "index.ts"), "hello");
  mkdirSync(join(scratch.path, ".void"));
  writeFileSync(join(scratch.path, ".void/project.json"), JSON.stringify(link));
  const dest = previewWorkspace(relative(process.cwd(), app), scratch.path);
  expect(
    JSON.parse(readFileSync(join(dest, ".void/project.json"), "utf8")),
  ).toEqual(link);
  expect(readFileSync(join(dest, "index.ts"), "utf8")).toBe("hello");
  expect(existsSync(join(dest, ".dev.vars"))).toBe(false);
  expect(existsSync(join(dest, ".env.local"))).toBe(false);
  expect(readFileSync(production, "utf8")).toBe("original");
});
