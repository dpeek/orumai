import type {
  D1Database,
  Request as CloudflareRequest,
  WebSocket as CloudflareWebSocket,
} from "@cloudflare/workers-types";
import photonModule from "@cf-wasm/photon/photon.wasm";
import resvgModule from "@resvg/resvg-wasm/index_bg.wasm";
import { DurableObject } from "cloudflare:workers";
import { inboxChanged } from "../inbox-contract.ts";
import type { WorkspaceChange } from "../workspace-change-contract.ts";

import { createCompanyAvatarRenderer } from "./bitwarden/company-avatar-image.ts";
import { createSvgRasterizer } from "./bitwarden/website-icon-svg.ts";
import type worker from "./worker.ts";
import {
  isActiveSocketSession,
  publishWorkspaceChange,
  socketSession,
} from "./workspace-events.ts";

const rasterizeSvg = createSvgRasterizer(resvgModule);
const renderCompanyAvatar = createCompanyAvatarRenderer(photonModule);
// Load the application when an event arrives, outside isolate startup.
const loadWorker = () => import("./worker.ts");

export default {
  async fetch(request, env, context) {
    const { default: handler } = await loadWorker();
    return handler.fetch(
      request,
      env,
      context,
      rasterizeSvg,
      renderCompanyAvatar,
    );
  },
  async email(message, env, context) {
    const { default: handler } = await loadWorker();
    return handler.email(message, env, context);
  },
  async scheduled(event, env) {
    const { default: handler } = await loadWorker();
    return handler.scheduled(event, env);
  },
} satisfies typeof worker;

declare const WebSocketPair: typeof import("@cloudflare/workers-types").WebSocketPair;
declare const Response: typeof import("@cloudflare/workers-types").Response;

// Keep the existing namespaces intact for rollback and account deletion.
// Hibernating sockets from an earlier release can still wake these classes.
class RetiredReplica extends DurableObject {
  fetch() {
    return new Response(null, { status: 410 });
  }

  webSocketMessage(socket: CloudflareWebSocket) {
    socket.close(1001, "Sync retired. Reload Orumai.");
  }

  async eraseAccount() {
    for (const socket of this.ctx.getWebSockets())
      if (socket.readyState === WebSocket.OPEN)
        socket.close(1008, "Session ended");
    await this.ctx.storage.deleteAll();
  }
}

export class TasksReplica extends RetiredReplica {}
export class SavedLinks extends RetiredReplica {}
export class FilesIndexReplica extends RetiredReplica {}

export class InboxUpdates extends DurableObject<{ DB: D1Database }> {
  fetch(request: CloudflareRequest) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const session = socketSession(request.headers);
      if (!session || !(await isActiveSocketSession(this.env.DB, session)))
        return new Response(null, { status: 403 });

      const pair = new WebSocketPair();
      const tag = "accountId" in session ? session.accountId : "runner";
      this.ctx.acceptWebSocket(pair[1], [tag]);
      pair[1].serializeAttachment(session);
      return new Response(null, { status: 101, webSocket: pair[0] });
    });
  }

  async publish(
    change: WorkspaceChange = inboxChanged,
    accountId?: string,
    sourceMailbox?: string,
  ) {
    await publishWorkspaceChange(
      this.env.DB,
      this.ctx.getWebSockets(),
      change,
      accountId,
      sourceMailbox,
    );
  }

  disconnectAccount(accountId: string) {
    for (const socket of this.ctx.getWebSockets(accountId))
      if (socket.readyState === WebSocket.OPEN)
        socket.close(1008, "Session ended");
  }

  webSocketMessage(socket: CloudflareWebSocket) {
    socket.close(1003, "Notifications only");
  }
}
