import { Schema } from "effect";
import { ItemId } from "./items-contract.ts";

// Only this allowlisted subset may cross the MCP boundary. Never forward
// exception messages, SQL, bound parameters or stacks to the caller.
export const McpDiagnostic = Schema.Struct({
  kind: Schema.Literals(["depth", "temporary", "unknown"]),
  reference: ItemId,
});
export type McpDiagnostic = typeof McpDiagnostic.Type;
