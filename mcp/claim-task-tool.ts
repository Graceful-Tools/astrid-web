import type { OAuthAPIClient } from "./oauth-api-client"
import { deriveWorkerIdentity, workerIdentityFields, type WorkerIdentity } from "../packages/astrid-sdk/src/worker-identity"

type ClaimTaskClient = Pick<OAuthAPIClient, "claimTask">

/**
 * Over stdio this MCP server runs once per agent session (a Claude Code, Codex or Copilot CLI
 * session on one machine), so its device and parent process are that session's (ADEV-676).
 * Behind the hosted /mcp endpoint they would be the web server's, so a hosted call passes
 * `identity: null` and the claim carries only what the caller sent (its worker id).
 */
export async function callClaimTaskTool(
  client: ClaimTaskClient,
  args: unknown,
  identity: (() => WorkerIdentity) | null = () => deriveWorkerIdentity(),
) {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    throw new Error("taskId is required")
  }

  const input = args as { taskId?: unknown; action?: unknown; agent?: unknown; worker?: unknown }
  if (typeof input.taskId !== "string" || !input.taskId) {
    throw new Error("taskId is required")
  }
  if (input.action !== "claim" && input.action !== "resume" && input.action !== "release" && input.action !== "heartbeat") {
    throw new Error("action must be claim, resume, release, or heartbeat")
  }
  if (input.agent !== undefined && typeof input.agent !== "string") {
    throw new Error("agent must be a mailbox name")
  }
  if (input.worker !== undefined && typeof input.worker !== "string") {
    throw new Error("worker must be a worker id")
  }

  const data = await client.claimTask(input.taskId, {
    action: input.action,
    ...(input.agent ? { agentMailbox: input.agent } : {}),
    ...(input.worker ? { workerId: input.worker } : {}),
    // Which device and session (ADEV-676), on a claim only: the event it records is the claim's.
    ...(input.action === "claim" && identity ? workerIdentityFields(identity()) : {}),
  })
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] }
}
