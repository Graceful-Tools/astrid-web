#!/usr/bin/env tsx

import { randomBytes } from "node:crypto"
import { spawn } from "node:child_process"
import { mcpTokenStorageFields } from "@/lib/mcp-token"
import {
  FIXALL_AGENT_EMAIL,
  FIXALL_REPOSITORIES,
  parseFixallMcpRotationOptions,
  recoverActiveStagedToken,
  runSerializedFixallMcpRotation,
  validateFixallAgent,
  withRotationLock,
} from "./lib/fixall-mcp-rotation"
import { withScriptPrisma } from "./lib/script-prisma"

const TOKEN_DESCRIPTION = "GitHub Actions fixall token"

function runGh(args: string[], stdin?: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("gh", args, { stdio: ["pipe", "pipe", "pipe"] })
    let stderr = ""

    child.stderr.setEncoding("utf8")
    child.stderr.on("data", chunk => {
      stderr += chunk
    })
    child.stdout.resume()
    child.on("error", reject)
    child.on("close", code => {
      if (code === 0) resolve()
      else reject(new Error(`gh ${args.slice(0, 2).join(" ")} failed: ${stderr.trim() || `exit ${code}`}`))
    })

    if (stdin !== undefined) child.stdin.end(stdin)
    else child.stdin.end()
  })
}

async function main() {
  const options = parseFixallMcpRotationOptions(process.argv.slice(2))
  const databaseUrl = process.env[options.databaseUrlEnv]
  if (!databaseUrl) {
    throw new Error(`${options.databaseUrlEnv} is not set; this script never loads .env.local implicitly`)
  }
  if (options.mode === "apply" && !process.env.ENCRYPTION_KEY) {
    throw new Error("ENCRYPTION_KEY is required to store the MCP token encrypted")
  }

  await withScriptPrisma(async ({ db, models }) => {
    const agent = await models.User
      .select("id", "email", "isAIAgent", "isActive")
      .first({ email: FIXALL_AGENT_EMAIL })
    validateFixallAgent(agent)

    const activeTokens = models.MCPToken.where({ userId: agent.id, isActive: true })
    const { count: activeTokenCount } = await activeTokens.aggregate(tokens => ({ count: tokens.count() }))

    console.log(`Validated active fixall agent: ${FIXALL_AGENT_EMAIL}`)
    console.log(`Active agent tokens to replace after propagation: ${activeTokenCount}`)
    console.log(`GitHub repositories to update: ${FIXALL_REPOSITORIES.join(", ")}`)

    if (options.mode === "dry-run") {
      console.log("Dry run complete; no token was generated, stored, or sent to GitHub.")
      return
    }

    for (const repository of FIXALL_REPOSITORIES) {
      await runGh(["repo", "view", repository, "--json", "nameWithOwner"])
    }

    const plaintext = `astrid_mcp_${randomBytes(32).toString("hex")}`
    const stagedToken = await models.MCPToken.select("id").create({
      ...mcpTokenStorageFields(plaintext),
      userId: agent.id,
      permissions: ["read", "write"],
      description: TOKEN_DESCRIPTION,
      isActive: true,
    })

    // Not on the connection that holds the rotation lock, so it stays when that transaction fails.
    const ensureStagedTokenActive = async () => {
      const activated = await models.MCPToken.where({ id: stagedToken.id }).updateAndCount({ isActive: true })
      if (activated !== 1) throw new Error("The staged token no longer exists")
    }

    let githubPropagationStarted = false
    const deactivatedCount = await recoverActiveStagedToken(
      () => runSerializedFixallMcpRotation(
        plaintext,
        operation => withRotationLock(db, operation),
        ensureStagedTokenActive,
        async (repository, token) => {
          githubPropagationStarted = true
          await runGh(["secret", "set", "ASTRID_MCP_TOKEN", "--repo", repository], token)
          console.log(`Updated ASTRID_MCP_TOKEN for ${repository}`)
        },
        () => activeTokens.where(token => token.id.neq(stagedToken.id)).updateAndCount({ isActive: false }),
      ),
      ensureStagedTokenActive,
    ).catch(error => {
      if (githubPropagationStarted) {
        console.error(
          "GitHub propagation or retirement was incomplete. A fresh recovery transaction kept the published staged token active; rerun the command to converge both repositories.",
        )
      }
      throw error
    })

    console.log(`Rotation complete; deactivated ${deactivatedCount} superseded agent token(s).`)
  }, { url: databaseUrl })
}

main().catch(error => {
  console.error(`Credential rotation failed: ${error instanceof Error ? error.message : error}`)
  process.exit(1)
})
