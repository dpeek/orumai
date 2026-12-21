import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { taskRunnerMcpPath } from "@orumai/core/cli-auth";
import { Schema, Struct } from "effect";
import { Tag, tagNameKey } from "../../apps/web/src/items-contract.ts";
import { McpDiagnostic } from "../../apps/web/src/mcp-diagnostic.ts";
import {
  McpProjectPage,
  McpTask,
  McpTaskPage,
  McpTaskReceipt,
} from "../../apps/web/src/mcp-tasks-contract.ts";
import {
  TaskAttachment,
  taskAttachmentLimit,
} from "../../apps/web/src/task-attachment-contract.ts";
import type { Project } from "../../apps/web/src/task-projects-contract.ts";
import {
  TaskApprovalResult,
  type TaskApprovalCheck,
  TaskRunClaimReceipt,
  TaskRunUpdateReceipt,
  type TaskRunClaim,
  type TaskRunUpdate,
} from "../../apps/web/src/task-run-contract.ts";

const TagPage = Schema.Struct({
  tags: Schema.Array(Tag),
  nextOffset: Schema.NullOr(Schema.Int),
});
// Older workers omit the dependency lists. Eligibility is checked by
// list_tasks and again when claiming the run, independently of get_task.
const RunnerTaskResult = Schema.Struct({
  task: Schema.Struct(Struct.omit(McpTask.fields, ["dependsOn", "blocks"])),
});
const readyTag = "ready";
type ClaimArgs = [
  taskId: string,
  revision: string,
  runId: string,
  source?: typeof TaskRunClaim.Type.source,
];

export type QueueConnection = {
  origin: string;
  token: string;
  signal: AbortSignal;
};

export async function withTaskQueue<A>(
  { origin, token, signal }: QueueConnection,
  project: Project | null,
  use: (queue: TaskQueue) => Promise<A>,
) {
  const queue = new TaskQueue(origin, token, signal, project);
  try {
    await queue.connect();
    return await use(queue);
  } finally {
    await queue.close();
  }
}

export class TaskQueue {
  private readonly client = new Client({
    name: "Orumai task runner",
    version: "1.0.0",
  });

  constructor(
    private readonly origin: string,
    private readonly token: string,
    private readonly signal: AbortSignal,
    private readonly project: Project | null = null,
  ) {}

  async connect() {
    const transport = new StreamableHTTPClientTransport(
      new URL(taskRunnerMcpPath, this.origin),
      {
        requestInit: {
          headers: { authorization: `Bearer ${this.token}` },
          credentials: "omit",
          redirect: "error",
        },
      },
    );
    await this.client.connect(transport, {
      timeout: 15_000,
      signal: this.signal,
    });
  }

  close() {
    return this.client.close();
  }

  private call(name: string, args: Record<string, unknown>) {
    return this.client.callTool(
      { name, arguments: args },
      { timeout: 15_000, signal: this.signal },
    );
  }

  private async read<A>(
    schema: Schema.Decoder<A>,
    name: string,
    args: Record<string, unknown>,
  ) {
    const result = await this.call(name, args);
    if (result.isError) {
      const diagnostic = result._meta?.orumai;
      if (!Schema.is(McpDiagnostic)(diagnostic))
        throw new Error(`MCP ${name} failed.`);
      const reason = {
        depth: "D1 expression depth exceeded. The query needs a fix.",
        temporary: "Temporary service failure.",
        unknown: "Unexpected service failure.",
      }[diagnostic.kind];
      throw new Error(
        `MCP ${name} failed. ${reason} Reference ${diagnostic.reference}.`,
      );
    }
    return Schema.decodeUnknownSync(schema)(result.structuredContent);
  }

  private async findReadyTag() {
    let offset: number | null = 0;
    while (offset !== null) {
      const page: typeof TagPage.Type = await this.read(TagPage, "list_tags", {
        query: readyTag,
        limit: 100,
        offset,
      });
      const tag = page.tags.find(({ name }) => tagNameKey(name) === readyTag);
      if (tag) return tag;
      if (page.nextOffset !== null && page.nextOffset <= offset)
        throw new Error("MCP returned an invalid tag page offset.");
      offset = page.nextOffset;
    }
  }

  async listProjects() {
    const projects = new Map<string, Project>();
    let offset: number | null = 0;
    while (offset !== null) {
      const page: typeof McpProjectPage.Type = await this.read(
        McpProjectPage,
        "list_projects",
        { limit: 100, offset },
      );
      for (const project of page.projects) projects.set(project.id, project);
      if (page.nextOffset !== null && page.nextOffset <= offset)
        throw new Error("MCP returned an invalid project page offset.");
      offset = page.nextOffset;
    }
    return [...projects.values()];
  }

  matchesProject(project: Project | null) {
    return (
      project !== null &&
      project.id === this.project?.id &&
      project.repositoryUrl === this.project.repositoryUrl &&
      project.baseBranch === this.project.baseBranch
    );
  }

  async next() {
    if (!this.project) return;
    const candidates = {
      projectId: this.project.id,
      approvalProtocol: 1,
      status: "not-started",
      unblockedOnly: true,
      limit: 1,
    };
    const tag = await this.findReadyTag();
    if (tag) {
      const { tasks } = await this.read(McpTaskPage, "list_tasks", {
        ...candidates,
        tagId: tag.id,
      });
      const first = tasks[0];
      if (first)
        return { id: first.id, source: "ready-tag" as const, tagId: tag.id };
    }

    const { tasks } = await this.read(McpTaskPage, "list_tasks", {
      ...candidates,
      assignee: "oru",
    });
    const first = tasks[0];
    if (first) return { id: first.id, source: "assignment" as const };
  }

  async get(id: string) {
    const { task } = await this.read(RunnerTaskResult, "get_task", { id });
    if (task.id !== id) throw new Error("MCP returned a different task ID.");
    return task;
  }

  // Revision-only callers cannot enforce a release restriction.
  async claim(...args: ClaimArgs) {
    return (await this.requestClaim(args, false))?.revision ?? undefined;
  }

  claimRun(...args: ClaimArgs) {
    return this.requestClaim(args, true);
  }

  private async requestClaim(
    [taskId, revision, runId, source = "ready-tag"]: ClaimArgs,
    supportsApprovals: boolean,
  ) {
    if (!this.project) return;
    return this.read(TaskRunClaimReceipt, "claim_task_run", {
      ...(supportsApprovals ? { approvalProtocol: 1 } : {}),
      taskId,
      revision,
      runId,
      projectId: this.project.id,
      source,
      repository: {
        url: this.project.repositoryUrl,
        baseBranch: this.project.baseBranch,
      },
    });
  }

  async assertApproval(check: TaskApprovalCheck) {
    const result = await this.read(
      TaskApprovalResult,
      "check_task_approval",
      check,
    );
    if (!result.allowed)
      throw new Error(
        "The task, its prerequisites or release approval changed. Review it in Decisions before publishing.",
      );
  }

  async report(taskId: string, runId: string, update: TaskRunUpdate) {
    const receipt = await this.read(TaskRunUpdateReceipt, "update_task_run", {
      taskId,
      runId,
      update,
    });
    return receipt.status;
  }

  async complete(id: string, revision: string) {
    const current = await this.get(id);
    if (current.status === "completed") return "completed";
    if (current.revision !== revision || current.status !== "in-progress")
      return "changed";
    const result = await this.call("update_task", {
      id,
      revision,
      status: "completed",
    });
    if (result.isError) {
      const current = await this.get(id);
      if (current.revision !== revision) return "changed";
      throw new Error("MCP could not set task status to completed.");
    }
    const receipt = Schema.decodeUnknownSync(McpTaskReceipt)(
      result.structuredContent,
    );
    if (receipt.id !== id || receipt.revision === revision)
      throw new Error("MCP returned an unexpected task update receipt.");
    return "completed";
  }

  async screenshot(taskId: string, attachment: typeof TaskAttachment.Type) {
    const result = await this.call("get_task_attachment", {
      taskId,
      attachmentId: attachment.id,
    });
    const image = result.content.find((part) => part.type === "image");
    if (
      result.isError ||
      !image ||
      image.mimeType !== attachment.mediaType ||
      image.data.length > Math.ceil(taskAttachmentLimit / 3) * 4
    )
      throw new Error("MCP could not read a task screenshot.");
    const bytes = Buffer.from(image.data, "base64");
    if (bytes.length !== attachment.size)
      throw new Error("MCP returned an incomplete task screenshot.");
    return bytes;
  }
}
