import { expect } from "@effect/vitest";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { linksReadScope, linksWriteScope } from "@orumai/core/links";
import type { Database } from "bun:sqlite";
import { Schema } from "effect";
import { Base64Url } from "effect/encoding";
import {
  codexClientId,
  McpGrantList,
  mcpGrantsPath,
  tasksReadScope,
  tasksWriteScope,
} from "../mcp-access-contract.ts";
import { mcpOAuth } from "./mcp-oauth.ts";
import { password, setupWorker } from "./worker-test-fixture.ts";

export const defaultMcpScopes = [
  linksReadScope,
  linksWriteScope,
  tasksReadScope,
  tasksWriteScope,
];

export const mcpRequest = async (
  request: Awaited<ReturnType<typeof setupWorker>>["request"],
  path: string,
  token: string,
  method: string,
  params = {},
) => {
  const response = await request(path, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = await response.text();
  expect(response.status, body).toBe(200);
  const data = response.headers
    .get("content-type")
    ?.startsWith("text/event-stream")
    ? body.match(/^data: (.+)$/m)?.[1]
    : body;
  return JSON.parse(data ?? "") as {
    error?: { message: string };
    result?: {
      tools?: { name: string; annotations?: Record<string, boolean> }[];
      structuredContent?: unknown;
      content?: CallToolResult["content"];
      isError?: boolean;
    };
  };
};

export const setupMcp = async (
  sqlite: Database,
  bindings?: Parameters<typeof setupWorker>[1],
) => {
  const fixture = await setupWorker(sqlite, bindings);
  const { call, request, signIn, cookies, origin } = fixture;
  const session = cookies(await signIn(password));
  const resource = `${origin}/mcp`;
  const redirectUri = "http://127.0.0.1:52127/callback";
  const form = (
    path: string,
    fields: Record<string, string>,
    cookie?: string,
  ) =>
    request(path, {
      method: "POST",
      headers: { origin, ...(cookie ? { cookie } : {}) },
      body: new URLSearchParams(fields),
    });

  const connect = async (scopes?: string[], browserSession = session) => {
    const verifier = Base64Url.encode(
      crypto.getRandomValues(new Uint8Array(32)),
    );
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(verifier),
    );
    const authorization = new URLSearchParams({
      response_type: "code",
      client_id: codexClientId,
      redirect_uri: redirectUri,
      resource,
      code_challenge_method: "S256",
      code_challenge: Base64Url.encode(new Uint8Array(digest)),
      ...(scopes === undefined ? {} : { scope: scopes.join(" ") }),
    });
    const start = await request(
      `${mcpOAuth.paths.authorize}?${authorization}`,
      { headers: { cookie: browserSession } },
    );
    expect(start.status).toBe(303);
    const consentCookie = [browserSession, cookies(start)].join("; ");
    const consent = await request(mcpOAuth.paths.authorize, {
      headers: { cookie: consentCookie },
    });
    expect(consent.status).toBe(200);
    const csrf = (await consent.text()).match(
      /name="csrf" value="([^"]+)"/,
    )?.[1];
    expect(csrf).toBeDefined();
    const approved = await form(
      mcpOAuth.paths.authorize,
      { decision: "approve", csrf: csrf! },
      consentCookie,
    );
    expect(approved.status, await approved.clone().text()).toBe(303);
    const code = new URL(
      approved.headers.get("location") ?? "",
    ).searchParams.get("code");
    expect(code).toBeTruthy();
    const issued = await form(mcpOAuth.paths.token, {
      grant_type: "authorization_code",
      client_id: codexClientId,
      redirect_uri: redirectUri,
      resource,
      code: code!,
      code_verifier: verifier,
    });
    expect(issued.status, await issued.clone().text()).toBe(200);
    const grant = (await issued.json()) as {
      access_token: string;
      refresh_token: string;
      scope: string;
    };
    expect(grant.scope).toBe((scopes ?? defaultMcpScopes).join(" "));
    return grant;
  };

  const mcp = (token: string, method: string, params = {}) =>
    mcpRequest(request, "/mcp", token, method, params);
  const names = async (token: string) =>
    (await mcp(token, "tools/list")).result?.tools
      ?.map(({ name }) => name)
      .sort();
  const useTool = (token: string, name: string, args = {}) =>
    mcp(token, "tools/call", { name, arguments: args });
  const listGrants = async (browserSession = session) => {
    const response = await call(mcpGrantsPath, undefined, browserSession);
    expect(response.status).toBe(200);
    return Schema.decodeUnknownSync(McpGrantList)(await response.json());
  };
  return {
    ...fixture,
    session,
    origin,
    resource,
    form,
    connect,
    names,
    useTool,
    listGrants,
  };
};
