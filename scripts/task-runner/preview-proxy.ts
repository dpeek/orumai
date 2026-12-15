import {
  stripAccessHeaders,
  privateResponse,
  type PreviewAccess,
} from "./preview-access.ts";
import {
  loginNavigation,
  loginPreference,
  takeLoginPreference,
  rememberSignOut,
  signInPreview,
  type FixtureLogin,
} from "./preview-login.ts";
import { createHash } from "node:crypto";
import { PreviewError, commitPrefix, type PreviewRef } from "./preview-git.ts";
import { once } from "node:events";
import {
  createServer,
  request,
  ServerResponse,
  type IncomingMessage,
  type IncomingHttpHeaders,
} from "node:http";
import { PassThrough, type Duplex } from "node:stream";
import { createGzip } from "node:zlib";

export type PreviewSelector = PreviewRef | { kind: "run"; name: string };

type Acquire = (
  host: string,
  repo: string,
  port: number,
  ref?: PreviewSelector,
  refresh?: boolean,
) => Promise<{
  ready: Promise<{
    url: URL;
    signal: AbortSignal;
    sha?: string;
    socketPath?: string;
    login?: FixtureLogin;
  }>;
  release: () => void;
}>;

function end(client: ServerResponse | Duplex, status: number, message: string) {
  if (client.destroyed) return;
  if (client instanceof ServerResponse) {
    if (client.headersSent) return client.destroy();
    client.writeHead(status, {
      "content-type": "text/plain",
      "cache-control": "no-store",
    });
    client.end(message);
  } else {
    client.end(`HTTP/1.1 ${status} Error\r\nConnection: close\r\n\r\n`);
  }
}

function headers(input: IncomingHttpHeaders) {
  const result = { ...input };
  for (const name of [
    ...(input.connection ?? "").split(","),
    "connection",
    "keep-alive",
    "proxy-connection",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
  ])
    delete result[name.trim().toLowerCase()];
  return result;
}

// Pinned revisions may predate credentialed manifest requests. Only change
// the root-relative manifest, never an external manifest or an API response.
async function previewDocument(
  response: IncomingMessage,
  client: ServerResponse,
  incoming: IncomingHttpHeaders,
) {
  const chunks: Buffer[] = [];
  for await (const chunk of response) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  // A <base> can make even a root-relative href cross-origin. Preserve the
  // original bytes and validators when the document needs no intervention.
  if (body.includes("/manifest.webmanifest")) {
    let changed = false;
    let rootBase = true;
    const html = new HTMLRewriter()
      .on("base[href]", {
        element(base) {
          if (base.getAttribute("href") !== "/") rootBase = false;
        },
      })
      .on('link[rel="manifest"][href="/manifest.webmanifest"]', {
        element(link) {
          if (link.hasAttribute("crossorigin")) return;
          changed = true;
          link.setAttribute("crossorigin", "use-credentials");
        },
      })
      .transform(body.toString("utf8"));
    if (changed && rootBase) {
      delete incoming.etag;
      incoming["content-length"] = String(Buffer.byteLength(html));
      client.writeHead(200, incoming);
      client.end(html);
      return;
    }
  }
  client.writeHead(200, incoming);
  client.end(body);
}

// Stream a waiting page only for slow browser navigations. API requests
// (especially POSTs) wait for the same startup and are forwarded once.
function waitingPage(
  req: IncomingMessage,
  client: ServerResponse | Duplex,
  host: string,
) {
  if (
    !(client instanceof ServerResponse) ||
    req.method !== "GET" ||
    req.headers["sec-fetch-mode"] !== "navigate" ||
    !req.headers.accept?.includes("text/html")
  )
    return;
  return setTimeout(() => {
    if (client.destroyed) return;
    client.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    });
    client.write(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Starting ${host}</title>
<style>
  :root { color-scheme: light dark; font: 16px system-ui; }
  body { margin: 0; min-height: 100svh; display: grid; place-items: center; }
  main { padding: 2rem; text-align: center; overflow-wrap: anywhere; }
  h1 { font-size: 1.4rem; letter-spacing: -.03em; }
  progress { accent-color: #16775a; width: 12rem; }
</style>
<main><small>Oru preview</small><h1>Starting ${host}</h1>
<progress aria-label="Starting the development server"></progress>
<p>This page will reload when the server is ready.</p></main>`);
  }, 500);
}

type Route = { repo: string; ref?: PreviewSelector };

function previewRoutes(
  projects: ReadonlyMap<string, string>,
  domain = "localhost",
) {
  const suffix = "." + domain;
  // DNS labels cannot represent case-sensitive Git names, slashes or very
  // long refs. Keep those names out of the filesystem and generated HTML.
  const aliases = new Map<string, Route>();
  const bases = [...projects.keys()].sort((a, b) => b.length - a.length);
  function lookup(host: string): Route | undefined {
    const repo = projects.get(host);
    if (repo) return { repo };
    if (aliases.has(host)) return aliases.get(host);
    if (
      !host.endsWith(suffix) ||
      !/^[a-z0-9-]{1,63}$/u.test(host.slice(0, -suffix.length))
    )
      return;
    for (const base of bases) {
      const prefix = base.slice(0, -suffix.length) + "--";
      if (!host.startsWith(prefix)) continue;
      const name = host.slice(prefix.length, -suffix.length);
      if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(name)) continue;
      if (
        domain !== "localhost" &&
        (name === "chat" || /^r[0-9a-f]{32}$/u.test(name))
      ) {
        return {
          repo: projects.get(base)!,
          ref: { kind: "run", name: host.slice(0, -suffix.length) },
        };
      }
      return {
        repo: projects.get(base)!,
        ref: { name, kind: commitPrefix.test(name) ? "commit" : "branch" },
      };
    }
  }
  function alias(base: string, repo: string, request: URL) {
    const keys = ["oru-branch", "oru-origin", "oru-commit"] as const;
    const key = keys.find((key) => request.searchParams.has(key));
    if (!key) return;
    if (keys.flatMap((key) => request.searchParams.getAll(key)).length !== 1)
      throw new PreviewError(400, "Choose one Git preview selector.");
    const name = request.searchParams.get(key)!;
    const kind =
      key === "oru-origin"
        ? "origin"
        : key === "oru-commit"
          ? "commit"
          : "branch";
    if (
      !name ||
      name.length > 1024 ||
      (kind === "commit" && !commitPrefix.test(name))
    )
      throw new PreviewError(400, "Invalid Git preview selector.");
    const id = createHash("sha256")
      .update(JSON.stringify([base, name]))
      .digest("hex")
      .slice(0, 24);
    const host = kind + "-" + id + suffix;
    if (projects.has(host))
      throw new PreviewError(409, "Preview host already registered.");
    aliases.set(host, { repo, ref: { name, kind } });
    request.hostname = host;
    request.searchParams.delete(key);
    return request.href;
  }
  return { lookup, alias };
}

// Vite can fan out to hundreds of simultaneous imports. Limit new GETs
// per preview until upstream sends headers, so streams don't hold a slot.
function previewConnections() {
  const queues = new Map<
    string,
    { active: number; waiting: Array<() => void> }
  >();
  return async (host: string) => {
    let queue = queues.get(host);
    if (!queue) {
      queue = { active: 0, waiting: [] };
      queues.set(host, queue);
    }
    if (queue.active < 24) queue.active++;
    else await new Promise<void>((resume) => queue.waiting.push(resume));
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = queue.waiting.shift();
      if (next) next();
      else if (--queue.active === 0) queues.delete(host);
    };
  };
}

export async function listenForPreviews(
  routes: ReadonlyMap<string, string>,
  port: number,
  acquire: Acquire,
  access?: PreviewAccess,
) {
  const { lookup, alias } = previewRoutes(routes, access?.domain);
  const connection = previewConnections();
  const server = createServer();
  const sockets = new Set<Duplex>();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  async function forward(
    req: IncomingMessage,
    client: ServerResponse | Duplex,
    head?: Buffer,
  ) {
    const authority = req.headers.host?.toLowerCase() ?? "";
    const host = authority.split(":")[0]!;
    if (
      access &&
      (req.headers["x-forwarded-proto"] !== "https" ||
        !(await access.authorized(req.headers["cf-access-jwt-assertion"])))
    )
      return end(client, 403, "Cloudflare Access required.");
    const route = lookup(host);
    const origin = (access ? "https://" : "http://") + authority;
    if (
      !route ||
      authority !== (access || port === 80 ? host : host + ":" + port)
    )
      return end(client, 404, "Unknown preview host.");
    if (
      (req.headers.origin && req.headers.origin !== origin) ||
      (req.headers["sec-fetch-site"] === "cross-site" &&
        req.headers["sec-fetch-mode"] !== "navigate")
    )
      return end(client, 403, "Unexpected preview origin.");
    if (
      !req.url?.startsWith("/") ||
      req.url.startsWith("//") ||
      (head && req.headers.upgrade?.toLowerCase() !== "websocket")
    )
      return end(client, 400, "Invalid preview request.");

    if (
      !route.ref &&
      req.method === "GET" &&
      client instanceof ServerResponse &&
      req.url.includes("?")
    ) {
      const location = alias(host, route.repo, new URL(origin + req.url));
      if (location) {
        client.writeHead(302, { location, "cache-control": "no-store" });
        client.end();
        return;
      }
    }
    // Keep assets and HMR on the selected revision. A new navigation
    // (or a plain HTTP GET without browser metadata) rechecks the branch.
    const refresh =
      req.method === "GET" &&
      !head &&
      (!req.headers["sec-fetch-mode"] ||
        req.headers["sec-fetch-mode"] === "navigate");
    // A remote ref lookup can itself take longer than the waiting page
    // delay. Only reload for a cold start, never for the lookup itself.
    const lease = await acquire(host, route.repo, port, route.ref, refresh);
    const waiting = waitingPage(req, client, host);
    let releaseConnection: (() => void) | undefined;
    try {
      const target = await lease.ready;
      const { url, signal, sha, socketPath } = target;
      clearTimeout(waiting);
      signal.throwIfAborted();
      if (client.destroyed) return;
      if (client instanceof ServerResponse && client.headersSent) {
        client.end('<meta http-equiv="refresh" content="0">');
        return;
      }
      if (!head && req.method === "GET") {
        releaseConnection = await connection(host);
        if (client.destroyed) return;
        signal.throwIfAborted();
      }
      const outgoing = headers(req.headers);
      if (access) stripAccessHeaders(outgoing);
      if (access && req.headers.accept?.includes("text/html"))
        outgoing["accept-encoding"] = "identity";
      const login = access && target.login;
      const manual = access && takeLoginPreference(outgoing);
      let sessionCookie: string | undefined;
      if (login && client instanceof ServerResponse) {
        const navigation = loginNavigation(req, origin);
        if (navigation) {
          const preference = loginPreference(navigation);
          if (preference) {
            client.writeHead(303, preference);
            client.end();
            return;
          }
          if (!manual) {
            // An unavailable or incompatible login must leave the form usable.
            sessionCookie = await signInPreview(
              target,
              login,
              outgoing.cookie,
            ).catch(() => undefined);
            if (client.destroyed) return;
            signal.throwIfAborted();
          }
        }
      }
      outgoing.host = url.host;
      if (outgoing.origin) outgoing.origin = url.origin;
      if (head) {
        outgoing.connection = "Upgrade";
        outgoing.upgrade = "websocket";
      } else if (socketPath) {
        // Older live relays destroy their Unix socket on upstream close.
        // Keep HTTP open through the response, then let the proxy close it.
        outgoing.connection = "keep-alive";
      }
      await new Promise<void>((resolve) => {
        const proxy = request(url, {
          ...(socketPath ? { socketPath } : {}),
          method: req.method,
          path: req.url,
          headers: outgoing,
          agent: false,
        });
        const abort = () => client.destroy();
        signal.addEventListener("abort", abort, { once: true });
        client.once("close", () => {
          signal.removeEventListener("abort", abort);
          proxy.destroy();
          resolve();
        });
        proxy.on("error", () =>
          end(client, 502, "Preview server unavailable."),
        );
        proxy.on("response", (response) => {
          releaseConnection?.();
          if (!(client instanceof ServerResponse)) {
            response.destroy();
            return end(client, 502, "Upgrade failed.");
          }
          const incoming = headers(response.headers);
          if (access) privateResponse(incoming);
          if (login) rememberSignOut(req, response, incoming);
          if (
            sessionCookie &&
            response.statusCode === 200 &&
            incoming["content-type"]?.startsWith("text/html")
          )
            (incoming["set-cookie"] ??= []).push(sessionCookie);
          // Undo only the exact origin translation we made on this request.
          // Do not grant access if the upstream omitted or denied the origin.
          if (
            req.headers.origin === origin &&
            incoming["access-control-allow-origin"] === url.origin
          )
            incoming["access-control-allow-origin"] = origin;
          if (sha) incoming["x-oru-commit"] = sha;
          if (incoming.location) {
            const redirect = URL.parse(incoming.location);
            if (redirect?.origin === url.origin)
              incoming.location =
                origin + redirect.pathname + redirect.search + redirect.hash;
          }
          response.on("error", abort);
          const length = Number(incoming["content-length"]);
          const asset =
            access &&
            req.method === "GET" &&
            response.statusCode === 200 &&
            !incoming["content-encoding"] &&
            !incoming["content-range"] &&
            length > 0;
          const type = incoming["content-type"]?.split(";")[0]?.toLowerCase();
          if (asset && type === "text/html" && length <= 1024 * 1024)
            return void previewDocument(response, client, incoming).catch(
              abort,
            );
          // A cold Vite navigation can send dozens of multi-megabyte modules
          // over the same tunnel. Compress these before the upload.
          const compress =
            asset &&
            length >= 4096 &&
            (type === "text/javascript" ||
              type === "application/javascript" ||
              type === "text/css") &&
            /(?:^|,)\s*gzip\s*(?:,|$)/iu.test(
              String(req.headers["accept-encoding"]),
            );
          if (compress) {
            delete incoming["content-length"];
            delete incoming.etag;
            incoming["content-encoding"] = "gzip";
            incoming.vary = incoming.vary
              ? incoming.vary + ", Accept-Encoding"
              : "Accept-Encoding";
          }
          client.writeHead(response.statusCode ?? 502, incoming);
          // A live relay started by an older runner may drop queued writes
          // when Vite's keep-alive expires. Drain finite assets promptly even
          // when the tunnel applies backpressure. Leave streaming APIs alone.
          let stream: NodeJS.ReadableStream = response;
          if (socketPath && req.method === "GET" && length > 0) {
            const buffer = new PassThrough({
              highWaterMark: Math.min(length + 1, 8 * 1024 * 1024),
            });
            client.once("close", () => buffer.destroy());
            stream = stream.pipe(buffer).on("error", abort);
          }
          if (compress) {
            const gzip = createGzip({ level: 1 });
            client.once("close", () => gzip.destroy());
            stream = stream.pipe(gzip).on("error", abort);
          }
          stream.pipe(client);
        });
        proxy.on("upgrade", (response, upstream, extra) => {
          if (client instanceof ServerResponse || client.destroyed || !head) {
            upstream.destroy();
            return abort();
          }
          client.once("close", () => upstream.destroy());
          upstream.once("close", abort).on("error", abort);
          client.write("HTTP/1.1 101 Switching Protocols\r\n");
          for (let i = 0; i < response.rawHeaders.length; i += 2) {
            const key = response.rawHeaders[i]!;
            if (access && key.toLowerCase() === "set-cookie") continue;
            client.write(`${key}: ${response.rawHeaders[i + 1]}\r\n`);
          }
          client.write("\r\n");
          if (extra.length) client.write(extra);
          if (head.length) upstream.write(head);
          client.pipe(upstream).pipe(client);
        });
        if (head) proxy.end();
        else req.pipe(proxy);
      });
    } catch (error) {
      if (!(client instanceof ServerResponse && client.headersSent))
        throw error;
      client.end(
        "<style>main{display:none}</style><p>Preview startup failed. Check the runner log and reload to retry.</p>",
      );
    } finally {
      clearTimeout(waiting);
      releaseConnection?.();
      lease.release();
    }
  }
  const handle = (
    req: IncomingMessage,
    client: ServerResponse | Duplex,
    head?: Buffer,
  ) => {
    client.on("error", () => client.destroy());
    req.on("error", () => client.destroy());
    void forward(req, client, head).catch((error: unknown) =>
      error instanceof PreviewError
        ? end(client, error.status, error.message)
        : end(
            client,
            503,
            "Preview startup failed. Check the runner log and retry.",
          ),
    );
  };
  server.on("request", handle);
  server.on("upgrade", handle);
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing preview port.");
  port = address.port;
  return {
    port,
    close() {
      server.close();
      for (const socket of sockets) socket.destroy();
    },
  };
}
