import type { CallToolResult } from "@modelcontextprotocol/server";
import { Schema } from "effect";
import type { McpDiagnostic } from "../mcp-diagnostic.ts";

export const pageFields = {
  limit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
  ),
  offset: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
};

export const standardSchema = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
) => Schema.toStandardSchemaV1(Schema.toStandardJSONSchemaV1(schema));

export const result = (
  structuredContent: Record<string, unknown>,
): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(structuredContent) }],
  structuredContent,
});

export const toolFailure = (text: string): CallToolResult => ({
  content: [{ type: "text", text }],
  isError: true,
});

// D1 sometimes wraps the SQLite error in a cause. Classify it in place,
// without copying SQL, request data or exception text to logs or clients.
const classify = (error: unknown): McpDiagnostic["kind"] => {
  let temporary = false;
  for (let i = 0; i < 5 && error instanceof Error; i++, error = error.cause) {
    if (
      /expression tree is too large|SQLITE_LIMIT_EXPR_DEPTH/i.test(
        error.message,
      )
    )
      return "depth";
    if (
      /SQLITE_BUSY|SQLITE_LOCKED|database is locked|overloaded|timed? ?out|temporarily unavailable|network connection lost/i.test(
        error.message,
      )
    )
      temporary = true;
  }
  return temporary ? "temporary" : "unknown";
};

export const runTool = async (
  failure: string,
  run: () => Promise<CallToolResult>,
  context?: {
    operation: string;
    reference: string;
    report: (diagnostic: McpDiagnostic) => Promise<void>;
  },
) => {
  try {
    return await run();
  } catch (error) {
    const diagnostic = {
      kind: classify(error),
      reference: context?.reference ?? crypto.randomUUID(),
    };
    console.error({ operation: context?.operation ?? failure, ...diagnostic });
    if (context) {
      try {
        await context.report(diagnostic);
      } catch {
        console.error({ operation: "record_mcp_failure", ...diagnostic });
      }
    }
    return { ...toolFailure(failure), _meta: { orumai: diagnostic } };
  }
};
