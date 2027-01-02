#!/usr/bin/env node

/**
 * Astrid MCP Server V3 - OAuth-Enabled
 *
 * This MCP server uses OAuth 2.0 client credentials flow for authentication,
 * eliminating the need for manual token provisioning.
 *
 * Configuration via environment variables:
 * - ASTRID_OAUTH_CLIENT_ID: OAuth client ID
 * - ASTRID_OAUTH_CLIENT_SECRET: OAuth client secret
 * - ASTRID_OAUTH_LIST_ID: Default list ID to operate on
 * - ASTRID_API_BASE_URL: API base URL (default: this brand's own origin)
 * - ASTRID_AGENT_ID: agent user id to sign comments as before the first
 *   get_agent_queue poll. Optional — polling declares the identity by itself.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js"
import { z } from "zod"
import { BRAND, mcpDefaultBaseUrl, mcpServerName } from "../lib/brand/config"
// Shared with mcp/task-schemas.ts and the v1 HTTP API — see lib/task-priority.ts
// for why this stopped being a literal in four places (task 17fea642).
import { MIN_TASK_PRIORITY, MAX_TASK_PRIORITY } from "../lib/task-priority"
import { createLogger } from "../lib/logger"
// The API client this server talks through — now in mcp/oauth-api-client.ts.
// Re-exported below rather than moved-and-forgotten, as OAUTH_MCP_TOOLS was.
import { OAuthAPIClient, type OAuthAPIClientOptions } from "./oauth-api-client"
import { fetchListMessages } from "./list-chat"
import { callSideTool } from "./side-tools"
import { compactQueue, compactTask, pageComments, toolJson } from "./compact-projection"

const log = createLogger("mcp.server-oauth")

// The Zod schemas that decide what create_task and update_task honour now live
// in ./task-schemas. Re-exported so importers — including the parity test that
// pins them against OAUTH_MCP_TOOLS — do not have to move with them.
import type { Task, TaskList, Comment } from "./api-shapes"
import { findLists } from "../lib/lists/find-lists"
import { CreateTaskSchema, GetListsSchema, GetTasksSchema, UpdateTaskSchema } from "./task-schemas"
export { CreateTaskSchema, UpdateTaskSchema }

const CreateCommentSchema = z.object({
  taskId: z.string(),
  content: z.string().min(1),
  type: z.enum(["TEXT", "MARKDOWN"]).default("TEXT"),
  /**
   * The mailbox this harness runs as — `claude`, `copilot`, `codex`, … or `me`
   * to sign as the authenticated user on purpose (AWTD-1311). Peeled off before
   * the write: it names the AUTHOR, not the task.
   */
  agent: z.string().optional(),
})

/**
 * OAuth API Client for Astrid. Exported for tests: the hosted /mcp endpoint builds one of these per
 * request, and the process-level token cache (task 11f578e0) is what keeps
 * that from minting a token per JSON-RPC call.
 */
/**
 * The tool schemas this server advertises — now in mcp/tool-definitions.ts.
 *
 * Re-exported rather than moved-and-forgotten: importers and the
 * schema-parity test address this module, and a rename would have been a
 * second, unrelated change riding along with the extraction.
 */
import { McpAgentIdentity } from "./agent-identity"
import { getOAuthMcpTools, OAUTH_MCP_TOOLS, queueRoutingParams } from './tool-definitions'
export { OAUTH_MCP_TOOLS }
export { OAuthAPIClient }

/**
 * MCP Server V3 - OAuth-Enabled
 */
export interface AstridMCPServerOptions extends OAuthAPIClientOptions {
  defaultListId?: string | null
}

export default class AstridMCPServerOAuth {
  /**
   * The HTTP transport builds a server per request, so without this the
   * "startup" banner is per-request output (task 2e15b42f).
   */
  private static bannerLogged = false

  private server: Server
  private oauthClient: OAuthAPIClient
  private defaultListId: string | null = null
  /** Who this server signs comments as — see mcp/agent-identity.ts (AWTD-878). */
  private readonly agentIdentity = new McpAgentIdentity()

  constructor(options: AstridMCPServerOptions = {}) {
    const baseUrl = options.baseUrl || mcpDefaultBaseUrl()
    this.oauthClient = new OAuthAPIClient(
      baseUrl,
      options.clientId,
      options.clientSecret,
      options.accessToken || null,
      options.hosted,
      options.localDispatch,
    )
    this.defaultListId =
      options.defaultListId ??
      process.env.ASTRID_OAUTH_LIST_ID ??
      null

    this.server = new Server(
      {
        name: mcpServerName("oauth"),
        version: "3.0.0",
      },
      {
        capabilities: {
          resources: {},
          tools: {},
        },
      }
    )

    this.setupHandlers()
  }

  private setupHandlers() {
    // List available tools
    this.server.setRequestHandler(ListToolsRequestSchema, async () => {
      return { tools: getOAuthMcpTools() }
    })

    // List available resources
    this.server.setRequestHandler(ListResourcesRequestSchema, async () => {
      return {
        resources: [
          {
            uri: "lists://all",
            name: "All Task Lists",
            description: "All task lists accessible via OAuth",
            mimeType: "application/json",
          },
        ],
      }
    })

    // Read resources
    this.server.setRequestHandler(ReadResourceRequestSchema, async (request: any) => {
      const { uri } = request.params

      if (uri === "lists://all") {
        return {
          contents: [
            {
              uri,
              mimeType: "application/json",
              text: JSON.stringify({
                description: "Task lists accessible via OAuth",
                authentication: "OAuth 2.0 client credentials flow",
                defaultListId: this.defaultListId,
              }),
            },
          ],
        }
      }

      throw new Error(`Unknown resource: ${uri}`)
    })

    // Handle tool calls
    this.server.setRequestHandler(CallToolRequestSchema, async (request: any) => {
      const { name, arguments: args } = request.params

      try {
        switch (name) {
          case "get_lists":
            return await this.getLists(args)
          case "get_tasks":
            return await this.getTasks(args)
          case "get_agent_queue":
            return await this.getAgentQueue(args)
          case "get_task":
            return await this.getTask(args)
          case "create_task":
            return await this.createTask(args)
          case "update_task":
            return await this.updateTask(args)
          case "add_comment":
            return await this.addComment(args)
          case "get_task_comments":
            return await this.getTaskComments(args)
          case "get_list_messages":
            return await this.getListMessages(args)
          default:
            const side = await callSideTool(this.oauthClient, name, args, agent => this.agentIdentity.resolveSignatureFor(agent, this.oauthClient), { localIdentity: this.server.transport instanceof StdioServerTransport })
            if (side) return side
            throw new Error(`Unknown tool: ${name}`)
        }
      } catch (error) {
        return {
          content: [
            {
              type: "text",
              text: `Error: ${error instanceof Error ? error.message : String(error)}`,
            },
          ],
          isError: true,
        }
      }
    })
  }

  /** Id and name unless `full`: whole, many lists are too large for a client to open (ADEV-1364). */
  private async getLists(input: unknown) {
    const args = GetListsSchema.parse(input ?? {})
    const data = await this.oauthClient.makeRequest<{ lists: TaskList[] }>("/api/v1/lists")
    const found = { ...findLists(data.lists, args), defaultListId: this.defaultListId }
    return { content: [{ type: "text", text: toolJson(found, !args.full) }] }
  }

  /**
   * The polling loop's one call.
   *
   * A thin proxy over GET /api/v1/agent-queue, which owns the queue rules
   * (Ready + assigned to this identity + due). Doing the filtering here instead
   * would put a second, drifting copy of "what may a loop work" in the MCP layer.
   */
  private async getAgentQueue(args: any) {
    if (!args?.agent) {
      throw new Error(
        "agent is required — pass the identity this harness runs as (claude, codex, copilot, openai, gemini)."
      )
    }

    const params = new URLSearchParams({ agent: String(args.agent), ...queueRoutingParams(args) })
    const listId = args.listId || this.defaultListId
    if (listId) params.append("listId", String(listId))
    // Flags are sent only when they differ from the API's default, so the MCP layer
    // holds no second copy of "what the default is" to drift from the API's.
    if (args.requireReady === false) params.append("requireReady", "false")
    if (args.includeUnassigned === true) params.append("includeUnassigned", "true")

    const data = await this.oauthClient.makeRequest<unknown>(
      `/api/v1/agent-queue?${params.toString()}`
    )

    // Polling as an identity IS the claim to be it, so the response is where
    // this server learns whose name to sign its comments with (AWTD-878).
    this.agentIdentity.observe(data)

    return { content: [{ type: "text", text: toolJson(compactQueue(data, args), args.compact) }] }
  }

  private async getTasks(input: unknown) {
    const args = GetTasksSchema.parse(input ?? {})
    const listId = args.listId || this.defaultListId

    if (!listId) {
      throw new Error(
        "No list ID provided and no default list configured. Set ASTRID_OAUTH_LIST_ID or provide listId parameter."
      )
    }

    const params = new URLSearchParams()
    params.append("listId", listId)
    if (!args.includeCompleted) params.append("completed", "false")
    params.append("cursor", args.cursor)
    for (const key of ["statusRole", "assigneeId", "assigneeEmail", "priority", "limit"] as const) {
      if (args[key] !== undefined) params.append(key, String(args[key]))
    }

    const data = await this.oauthClient.makeRequest<{
      tasks: Task[]
      nextCursor?: string
      meta?: { total: number; limit: number; offset: number }
    }>(
      `/api/v1/tasks?${params.toString()}`
    )

    return { content: [{ type: "text", text: toolJson({
      listId,
      tasks: data.tasks,
      nextCursor: data.nextCursor ?? null,
      hasMore: !!data.nextCursor,
      meta: data.meta,
    }) }] }
  }

  private async getTask(args: any) {
    const { taskId } = args

    if (!taskId) {
      throw new Error("taskId is required")
    }

    const data = await this.oauthClient.makeRequest<{ task: Task }>(
      `/api/v1/tasks/${taskId}`
    )

    return { content: [{ type: "text", text: toolJson(compactTask(data.task, args), args.compact) }] }
  }

  private async createTask(args: any) {
    /**
     * `listIds`, PLURAL, is the only key POST /api/v1/tasks reads.
     *
     * This sent `listId` — which that route never looks at — so the create
     * succeeded with zero list connections. The task was an orphan: `success:
     * true`, a real id, invisible on every board, findable only by id. There
     * was no error for an agent to notice and no board for a human to notice
     * it on, which is the failure mode where an agent reports "filed 6 tasks"
     * and the board shows none (task 86b5fbbf).
     *
     * The singular name stays as the friendlier tool surface; the array is
     * accepted too, and wins when both are sent.
     */
    const requestedListIds: string[] = Array.isArray(args.listIds)
      ? args.listIds.filter((id: unknown) => typeof id === "string" && id)
      : args.listId
        ? [args.listId]
        : this.defaultListId
          ? [this.defaultListId]
          : []

    if (requestedListIds.length === 0) {
      throw new Error(
        "No list ID provided and no default list configured. Set ASTRID_OAUTH_LIST_ID or provide listId parameter."
      )
    }

    /**
     * Hand the whole body to the schema rather than re-listing the fields.
     *
     * This used to name each field it forwarded, so a field the schema
     * accepted but this list forgot was dropped in silence — which is exactly
     * what happened to `assigneeId`, and to `repeatFrom`, which the tool
     * schema advertises (task ba84653c). One gate, in mcp/task-schemas.ts, is the
     * fix; a second hand-maintained list is the bug.
     *
     * listId/listIds are resolved above because they pick the target list
     * rather than describe the task, so they must not reach the strict schema.
     */
    const { listId: _listId, listIds: _listIds, ...taskArgs } = args ?? {}
    const taskData = CreateTaskSchema.parse(taskArgs)

    const data = await this.oauthClient.makeRequest<{ task: Task }>("/api/v1/tasks", {
      method: "POST",
      body: JSON.stringify({
        ...taskData,
        listIds: requestedListIds,
      }),
    })

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              success: true,
              task: data.task,
            },
            null,
            2
          ),
        },
      ],
    }
  }

  private async updateTask(args: any) {
    // Validate update data
    const updateData = UpdateTaskSchema.parse(args)
    // `agent` names the ACTOR, not the task, so it is peeled off here rather
    // than forwarded — the same reason createTask resolves listId before it
    // validates. Leaving it in `updates` would PUT it as a task field.
    const { taskId, agent, ...updates } = updateData

    // Signed like a comment (AWTD-974): the activity line this emits —
    // "marked this as complete" — otherwise carries the OAuth client owner's
    // name, because client-credentials auth resolves to the owner.
    const signature = await this.agentIdentity.resolveSignatureFor(agent, this.oauthClient)
    const data = await this.oauthClient.makeRequest<{ task: Task }>(
      `/api/v1/tasks/${taskId}`,
      {
        method: "PUT",
        body: JSON.stringify({ ...updates, ...signature }),
      }
    )

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              success: true,
              task: data.task,
            },
            null,
            2
          ),
        },
      ],
    }
  }

  private async addComment(args: any) {
    // Validate comment data
    const commentData = CreateCommentSchema.parse(args)

    const signature = await this.agentIdentity.resolveSignatureFor(commentData.agent, this.oauthClient)
    const data = await this.oauthClient.makeRequest<{ comment: Comment }>(
      `/api/v1/tasks/${commentData.taskId}/comments`,
      {
        method: "POST",
        body: JSON.stringify({
          content: commentData.content,
          type: commentData.type,
          ...signature,
        }),
      }
    )

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              success: true,
              comment: data.comment,
            },
            null,
            2
          ),
        },
      ],
    }
  }

  /** Read a list's chat thread (AWTD-963). The work is in mcp/list-chat.ts. */
  private async getListMessages(args: any) {
    if (!args?.listId) {
      throw new Error("listId is required")
    }

    const data = await fetchListMessages(this.oauthClient, {
      listId: String(args.listId),
      limit: args.limit,
      before: args.before,
    })

    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] }
  }

  private async getTaskComments(args: any) {
    const { taskId } = args

    if (!taskId) {
      throw new Error("taskId is required")
    }

    const data = await this.oauthClient.makeRequest<{ comments: Comment[] }>(
      `/api/v1/tasks/${taskId}/comments`
    )

    const page = pageComments(data.comments, args)
    const body = page ? { taskId, ...page } : { taskId, comments: data.comments }
    return { content: [{ type: "text", text: toolJson(body, args.compact) }] }
  }

  private logStartup(transportLabel: string) {
    // ONCE per process, at debug.
    //
    // This was three console.error lines, which Vercel classifies as ERROR —
    // and the HTTP transport constructs a new server instance per request, so
    // a startup banner became the project's single most common error line,
    // drowning the real ones (task 2e15b42f). The guard is what matters: at any
    // level, per-request is per-request.
    if (AstridMCPServerOAuth.bannerLogged) return
    AstridMCPServerOAuth.bannerLogged = true

    log.debug(
      {
        transport: transportLabel,
        baseUrl: mcpDefaultBaseUrl(),
        defaultList: this.defaultListId || null,
      },
      `${BRAND.appName} MCP Server (OAuth) ready`
    )
  }

  public async startWithTransport(transport: unknown, transportLabel = "custom") {
    await this.server.connect(transport as any)
    this.logStartup(transportLabel)
  }

  public async run() {
    const transport = new StdioServerTransport()
    await this.startWithTransport(transport, "stdio")
  }
}

// Run the server if this file is executed directly
if (require.main === module) {
  const server = new AstridMCPServerOAuth()
  server.run().catch(console.error)
}
