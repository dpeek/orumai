import { Schema } from "effect";

export const mcpLoginPath = "/connect/mcp";
export const mcpLoginQuery = "connect-mcp";
export const mcpSwitchAccountQuery = "switch-account";
export const mcpSwitchAccountPath = `${mcpLoginPath}?${mcpSwitchAccountQuery}=1`;
export const mcpAuthorizePath = "/oauth/mcp/authorize";
export const mcpGrantsPath = "/api/mcp-grants";
export const tasksReadScope = "tasks:read";
export const tasksWriteScope = "tasks:write";
export const mailReadScope = "mail:read";
export const mailTriageScope = "mail:triage";
export const mailSendScope = "mail:send";
export const filesReadScope = "files:read";
export const contactsReadScope = "contacts:read";
export const calendarReadScope = "calendar:read";
export const codexClientId = "oneapp-codex";
export const codexMetadataOrigin = "https://chatgpt.com";
export const isCodexMetadataId = (id: string) =>
  /^https:\/\/chatgpt\.com\/oauth\/codex(?:\/[A-Za-z0-9_-]{12})?\/client\.json$/u.test(
    id,
  );

export const McpGrantId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u),
);
export const McpGrant = Schema.Struct({
  id: McpGrantId,
  clientId: Schema.String,
  createdAt: Schema.Int,
  expiresAt: Schema.Int,
});
export const McpGrantList = Schema.Array(McpGrant);
