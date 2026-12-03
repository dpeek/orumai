import { basename } from "node:path";
import { parseArgs } from "node:util";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { Schema } from "effect";
import { ItemId } from "../apps/web/src/items-contract.ts";
import {
  codexClientId,
  mcpAuthorizePath,
  tasksWriteScope,
} from "../apps/web/src/mcp-access-contract.ts";
import { taskAttachmentLimit } from "../apps/web/src/task-attachment-contract.ts";

const authorize = async (resource: URL) => {
  const state = crypto.randomUUID();
  const verifier = crypto.getRandomValues(new Uint8Array(32)).toBase64({
    alphabet: "base64url",
    omitPadding: true,
  });
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  const { promise, resolve } = Promise.withResolvers<string | null>();
  const callback = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname, searchParams } = new URL(request.url);
      if (pathname !== "/callback" || searchParams.get("state") !== state)
        return new Response("Invalid authorization callback.", { status: 400 });
      const code = searchParams.get("code");
      resolve(code);
      return new Response(
        code
          ? "Authorization received. You can close this tab."
          : "Authorization declined.",
        {
          headers: {
            "cache-control": "no-store",
            "referrer-policy": "no-referrer",
          },
        },
      );
    },
  });
  const redirectUri = `http://127.0.0.1:${callback.port}/callback`;
  const url = new URL(mcpAuthorizePath, resource);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: codexClientId,
    redirect_uri: redirectUri,
    resource: resource.href,
    scope: tasksWriteScope,
    state,
    code_challenge: new Uint8Array(digest).toBase64({
      alphabet: "base64url",
      omitPadding: true,
    }),
    code_challenge_method: "S256",
  }).toString();
  const timer = setTimeout(() => resolve(null), 180_000);
  try {
    console.error(
      `Open this URL in your browser to approve screenshot uploads:\n${url.href}`,
    );
    const code = await promise;
    if (!code) throw new Error("Authorization declined or expired.");
    const response = await fetch(new URL("/oauth/mcp/token", resource), {
      method: "POST",
      redirect: "error",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: codexClientId,
        redirect_uri: redirectUri,
        resource: resource.href,
        code,
        code_verifier: verifier,
      }),
    });
    if (!response.ok)
      throw new Error(
        `Authorization exchange failed (HTTP ${response.status}).`,
      );
    const { access_token: token } = (await response.json()) as {
      access_token?: string;
    };
    if (!token)
      throw new Error("Authorization exchange returned no access token.");
    return token;
  } finally {
    clearTimeout(timer);
    await callback.stop();
  }
};

const run = async () => {
  const { values, positionals } = parseArgs({
    options: {
      origin: { type: "string", default: "https://orumai.app" },
      "request-id": { type: "string" },
      "task-id": { type: "string" },
    },
    allowPositionals: true,
  });
  const requestId = values["request-id"];
  const taskId = values["task-id"];
  const isId = Schema.is(ItemId);
  if (
    Boolean(requestId) === Boolean(taskId) ||
    !isId(requestId ?? taskId) ||
    !positionals.length ||
    positionals.length % 3 !== 0
  )
    throw new Error(
      "Supply --request-id UUID or --task-id UUID, followed by one or more FILE ATTACHMENT_UUID ALT_TEXT groups.",
    );

  const resource = new URL("/mcp", values.origin);
  if (
    resource.protocol !== "https:" &&
    !(
      resource.protocol === "http:" &&
      ["localhost", "127.0.0.1"].includes(resource.hostname)
    )
  )
    throw new Error("Use an HTTPS Orumai origin or local HTTP.");
  const target = requestId
    ? { mode: "new", requestId }
    : { mode: "existing", taskId };
  const images = [];
  for (let i = 0; i < positionals.length; i += 3) {
    const [path, attachmentId, altText] = positionals.slice(i, i + 3);
    if (!isId(attachmentId) || !path || !altText)
      throw new Error(
        "Supply a screenshot file, attachment UUID, and alt text for each image.",
      );
    const file = Bun.file(path);
    if (
      !(await file.exists()) ||
      file.size < 1 ||
      file.size > taskAttachmentLimit
    )
      throw new Error(
        `Choose a PNG or JPEG file up to 5 MiB. Check ${basename(path)}.`,
      );
    images.push({ file, filename: basename(path), attachmentId, altText });
  }
  const token = await authorize(resource);
  const client = new Client({
    name: "Codex Orumai screenshot uploader",
    version: "1.0.0",
  });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(resource, {
        requestInit: {
          headers: { authorization: `Bearer ${token}` },
          redirect: "error",
        },
      }),
    );
    for (const { file, ...metadata } of images) {
      const bytes = await file.bytes();
      if (bytes.byteLength > taskAttachmentLimit)
        throw new Error("Screenshot exceeds 5 MiB.");
      const reply = await client.callTool({
        name: "upload_task_screenshot",
        arguments: { ...metadata, target, base64: bytes.toBase64() },
      });
      if (reply.isError || !reply.structuredContent) {
        const error = reply.content.find((part) => part.type === "text");
        throw new Error(error?.text ?? "Could not stage the screenshot.");
      }
      console.log(JSON.stringify(reply.structuredContent));
    }
  } finally {
    await client.close();
  }
};

try {
  await run();
} catch (error) {
  console.error(
    error instanceof Error ? error.message : "Screenshot upload failed.",
  );
  process.exitCode = 1;
}
