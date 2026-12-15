import { expect, it, vi } from "@effect/vitest";
import { generateKeyPairSync, sign } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempDisposableSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { stageBundle } from "../src/preview-bundle.ts";

const access = { team: "example", aud: "c".repeat(64) };
const issuer = "https://example.cloudflareaccess.com";
const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "test" };

function token(extra: object = {}) {
  const part = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = {
    iss: issuer,
    aud: [access.aud],
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...extra,
  };
  const body = part({ alg: "RS256", kid: jwk.kid }) + "." + part(claims);
  return (
    body +
    "." +
    sign("RSA-SHA256", Buffer.from(body), privateKey).toString("base64url")
  );
}

function publicKeys() {
  return vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => Response.json({ keys: [jwk] }));
}

const options = {
  access,
  accountId: "a".repeat(32),
  worker: "preview-demo",
  expiresAt: new Date(Date.now() + 3600000).toISOString(),
};

function builtSite() {
  return mkdtempDisposableSync(join(process.cwd(), "oru-site-"));
}

function stage() {
  return mkdtempDisposableSync(join(tmpdir(), "oru-stage-"));
}

async function load(dir: string) {
  const root = join(dir, ".cloudflare/output/v1");
  const settings = JSON.parse(readFileSync(join(root, "config.json"), "utf8"));
  expect(settings.settings.accountId).toBe(options.accountId);
  expect(settings.buildContext.isPreview).toBe(true);
  const path = join(root, "workers/default");
  const config = JSON.parse(
    readFileSync(join(path, "worker.config.json"), "utf8"),
  );
  const worker = await import(
    /* @vite-ignore */ pathToFileURL(
      join(path, "bundle", config.manifest.mainModule),
    ).href
  );
  return { config, path, fetch: worker.default.fetch };
}

it("requires native Access on probes, regardless of forged headers", async () => {
  using out = stage();
  stageBundle(out.path, { ...options, access: undefined });
  const { config, fetch } = await load(out.path);
  expect(config.assets).toBeUndefined();
  const request = new Request("https://preview.example.org/", {
    headers: { "CF-Access-Jwt-Assertion": "forged" },
  });
  const denied = await fetch(request, {}, {});
  expect(denied.status).toBe(403);
  expect(denied.headers.get("Cache-Control")).toBe("private, no-store");
  const result = await fetch(request, {}, { access: {} });
  expect(await result.text()).toBe("Preparing preview.");
});

it("routes the isolated asset snapshot through the edge gate before serving anything", async () => {
  using site = builtSite();
  mkdirSync(join(site.path, ".vite"));
  for (const name of ["index.html", "_headers", "_redirects"])
    writeFileSync(join(site.path, name), "site");
  using out = stage();
  const assets = basename(site.path);
  stageBundle(out.path, { ...options, assets });
  using keys = publicKeys();
  const { config, path, fetch } = await load(out.path);
  expect(config).toMatchObject({
    name: options.worker,
    manifest: { type: "complete", mainModule: "index.mjs" },
    env: { ASSETS: { type: "assets" } },
    assets: { runWorkerFirst: true },
  });
  expect(readdirSync(join(path, "assets"))).toEqual(["index.html"]);
  const request = new Request("https://preview.example.org/index.html?sig=123");
  expect((await fetch(request, {}, {})).status).toBe(403);
  for (const assertion of [
    "x.y.z",
    token({ aud: ["wrong"] }),
    token({ iss: "https://other.cloudflareaccess.com" }),
    token({ exp: 1 }),
    token({ nbf: 9999999999 }),
    token().replace(/\.[^.]+$/, ".AA"),
  ]) {
    request.headers.set("CF-Access-Jwt-Assertion", assertion);
    expect((await fetch(request, {}, { access: {} })).status).toBe(403);
  }
  request.headers.set("CF-Access-Jwt-Assertion", token());
  keys.mockRejectedValueOnce(new Error("offline"));
  expect((await fetch(request, {}, {})).status).toBe(403);
  const response = await fetch(
    request,
    {
      ASSETS: {
        fetch: () =>
          new Response("site", {
            headers: {
              "Cache-Control": "public",
              "CDN-Cache-Control": "max-age=60",
            },
          }),
      },
    },
    {},
  );
  expect(keys).toHaveBeenCalledWith(
    issuer + "/cdn-cgi/access/certs",
    expect.objectContaining({ redirect: "manual" }),
  );
  expect(await response.text()).toBe("site");
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(response.headers.has("CDN-Cache-Control")).toBe(false);

  using expired = stage();
  stageBundle(expired.path, {
    ...options,
    assets,
    expiresAt: new Date(0).toISOString(),
  });
  const worker = await load(expired.path);
  for (const ctx of [{}, { access: {} }]) {
    const result = await worker.fetch(request, {}, ctx);
    expect(result.status).toBe(410);
    expect(result.headers.get("Cache-Control")).toBe("private, no-store");
  }
});

it("serves a standalone Worker and keeps Access credentials out of application requests", async () => {
  using site = builtSite();
  using out = stage();
  writeFileSync(
    join(site.path, "app.mjs"),
    `export default {
    async fetch(request) {
      return Response.json({headers:Object.fromEntries(request.headers), body:await request.text()});
    }
  }`,
  );
  writeFileSync(join(site.path, "index.html"), "site");
  stageBundle(out.path, {
    ...options,
    assets: basename(site.path),
    entry: basename(site.path) + "/app.mjs",
  });
  using _keys = publicKeys();
  const { fetch, path } = await load(out.path);
  expect(readdirSync(join(path, "assets"))).toEqual(["index.html"]);
  const result = await fetch(
    new Request("https://preview.example.org/api", {
      method: "POST",
      body: "hello",
      headers: {
        "CF-Access-Jwt-Assertion": token(),
        "CF-Access-Client-Secret": "service",
        Cookie: "theme=dark; CF_Authorization=secret",
      },
    }),
    {},
    { access: {} },
  );
  const payload = await result.json();
  expect(payload.body).toBe("hello");
  expect(payload.headers.cookie).toBe("theme=dark");
  expect(payload.headers["cf-access-jwt-assertion"]).toBeUndefined();
  expect(payload.headers["cf-access-client-secret"]).toBeUndefined();
});

it("refuses checkouts, escaped paths, symlinks, credentials and unbundled imports", () => {
  using site = builtSite();
  const dir = basename(site.path);
  const reject = (input: Partial<Parameters<typeof stageBundle>[1]>) => {
    using out = stage();
    expect(() => stageBundle(out.path, { ...options, ...input })).toThrow();
    expect(
      existsSync(join(out.path, ".cloudflare/output/v1/config.json")),
    ).toBe(false);
  };
  reject({ expiresAt: "never" });
  reject({ assets: dir, access: undefined });
  reject({ access: { ...access, team: "example.invalid/other" } });
  for (const assets of [".", site.path, "../", dir + "/..", dir])
    reject({ assets });
  writeFileSync(
    join(site.path, "app.js"),
    'import x from "../outside.js";export default x;',
  );
  reject({ entry: dir + "/app.js" });
  for (const name of [
    ".env",
    ".dev.vars",
    "token.key",
    "credentials.json",
    "code.map",
    "package.json",
  ]) {
    const path = join(site.path, "test-" + name.replace(".", "-"));
    mkdirSync(path);
    writeFileSync(join(path, name), "secret");
    reject({ assets: dir + "/" + basename(path) });
  }
  symlinkSync("app.js", join(site.path, "link.js"));
  reject({ entry: dir + "/link.js" });
  symlinkSync(".", join(site.path, "alias"));
  reject({ entry: dir + "/alias/app.js" });
});

it("preserves Vite's reachable chunks and constructs a fresh WorkerEntrypoint per request", async () => {
  using site = builtSite();
  using out = stage();
  mkdirSync(join(site.path, "chunks"));
  writeFileSync(join(site.path, "wrangler.json"), "unused");
  writeFileSync(join(site.path, ".dev.vars"), "unused");
  writeFileSync(join(site.path, "chunks/unused.js"), "unused");
  writeFileSync(
    join(site.path, "chunks/text.js"),
    'export const message = "hello";',
  );
  writeFileSync(
    join(site.path, "chunks/hello.js"),
    'export {message} from "./text.js";',
  );
  writeFileSync(
    join(site.path, "index.js"),
    `
  import { AsyncLocalStorage } from "node:async_hooks";
  import { message } from "./chunks/text.js";
  const local = new AsyncLocalStorage();
  export default class {
    constructor(ctx, env) { this.ctx = ctx; this.env = env; }
    async fetch() {
      const api = await import("./chunks/hello.js");
      return local.run(message, () => Response.json([this.ctx.id, this.env.id, local.getStore(), api.message]));
    }
  }`,
  );
  stageBundle(out.path, {
    ...options,
    entry: basename(site.path) + "/index.js",
  });
  const { config, fetch } = await load(out.path);
  expect(config.compatibilityFlags).toEqual(["nodejs_als"]);
  expect(Object.keys(config.manifest.modules).sort()).toEqual([
    "app/chunks/hello.js",
    "app/chunks/text.js",
    "app/index.js",
    "edge.mjs",
    "index.mjs",
  ]);
  using _keys = publicKeys();
  for (const id of [1, 2]) {
    const result = await fetch(
      new Request("https://preview.example.org/api/hello", {
        headers: { "CF-Access-Jwt-Assertion": token() },
      }),
      { id: 3 },
      { id },
    );
    expect(await result.json()).toEqual([id, 3, "hello", "hello"]);
  }
});

it("rejects server chunks outside the entry directory, including through symlinks", () => {
  using site = builtSite();
  mkdirSync(join(site.path, "ssr"));
  writeFileSync(join(site.path, "outside.js"), "export const value = true");
  symlinkSync("../outside.js", join(site.path, "ssr/link.js"));
  for (const specifier of [
    "../outside.js",
    "./link.js",
    "node:fs",
    "private-package",
  ]) {
    using out = stage();
    writeFileSync(
      join(site.path, "ssr/index.js"),
      `export default { fetch() { return import("${specifier}"); }}`,
    );
    expect(() =>
      stageBundle(out.path, {
        ...options,
        entry: basename(site.path) + "/ssr/index.js",
      }),
    ).toThrow();
  }
});
