/**
 * The SHARED client, not a new one.
 *
 * These modules each constructed their own PrismaClient, which bypassed the
 * `$extends` hook in lib/prisma.ts that watches for an assignee change and
 * dispatches the AI agent. So assigning a task to an agent through the MCP
 * server never started the agent — the single feature MCP exists to serve —
 * and each module also opened its own connection pool (task 390bccc3).
 */
import { prisma } from "../../lib/prisma"
import type { Prisma } from "@prisma/client"
import { LIST_PEOPLE_SELECT } from "../../lib/list-people"
import { hideProjectAddresses } from "../../lib/project-addresses"
import { createCommentWithSideEffects } from "../../services/comment.service"
/**
 * MCP comment handlers — addComment + getTaskComments.
 *
 * Both handlers share the same shape:
 *   1. Validate the MCP access token against the list and required permission
 *      (read for getTaskComments, write for addComment).
 *   2. Verify the target task exists and is in the requested list (defends
 *      against cross-list comment leakage).
 *   3. Do the Prisma operation and return the MCP "content" envelope.
 *
 * Pulled out of mcp-server-v2.ts so the server class can stop being a
 * grab-bag of method bodies — handler additions go into their own files
 * from now on.
 */

const { CreateCommentSchema } = require("../schemas")
const { validateAccessToken } = require("../access-token-validator")

/** This surface returns the parent task alongside the comment. */
const MCP_COMMENT_INCLUDE = {
  author: { select: { id: true, name: true, email: true, image: true, isAIAgent: true } },
  task: { select: { id: true, title: true } },
} as const


async function addComment(args: any) {
  const { accessToken, listId, comment } = args

  const { userId } = await validateAccessToken(accessToken, listId, "write")

  const validatedComment = CreateCommentSchema.parse(comment)

  const existingTask = await prisma.task.findFirst({
    where: {
      id: validatedComment.taskId,
      lists: { some: { id: listId } },
    },
    include: {
      assignee: {
        select: { id: true, email: true, name: true, isAIAgent: true, aiAgentType: true },
      },
      // name / ownerId / listMembers are the SSE audience. This handler used to
      // select only what the side effects read, because it broadcast nothing —
      // so a comment posted through the stdio MCP server reached no connected
      // client until something else made them refetch.
      lists: {
        select: {
          id: true,
          name: true,
          ...LIST_PEOPLE_SELECT,
          githubRepositoryId: true,
          aiAgentConfiguredBy: true,
        },
      },
    },
  })

  if (!existingTask) {
    throw new Error("Task not found in the specified list")
  }

  const outcome = await createCommentWithSideEffects<
    Prisma.CommentGetPayload<{ include: typeof MCP_COMMENT_INCLUDE }>
  >({
    task: existingTask,
    authorId: userId,
    content: validatedComment.content,
    type: validatedComment.type,
    // No clientRequestId: CreateCommentSchema in mcp/schemas.ts does not accept
    // one, so this surface has no retry idempotency. Adding it means changing
    // the schema, which is a wire change for every stdio MCP client.
    include: MCP_COMMENT_INCLUDE,
  })

  if (outcome.kind === 'invalid' || outcome.kind === 'conflict') {
    throw new Error(outcome.error)
  }

  const newComment = outcome.comment

  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(await hideProjectAddresses(userId, {
          success: true,
          comment: {
            id: newComment.id,
            content: newComment.content,
            type: newComment.type,
            createdAt: newComment.createdAt,
            author: newComment.author,
            task: newComment.task,
          },
        }, { listIds: [listId] })),
      },
    ],
  }
}

async function getTaskComments(args: any) {
  const { accessToken, listId, taskId } = args

  const { userId } = await validateAccessToken(accessToken, listId, "read")

  const existingTask = await prisma.task.findFirst({
    where: {
      id: taskId,
      lists: { some: { id: listId } },
    },
  })

  if (!existingTask) {
    throw new Error("Task not found in the specified list")
  }

  const comments = await prisma.comment.findMany({
    where: { taskId },
    include: {
      author: { select: { id: true, name: true, email: true } },
    },
    orderBy: { createdAt: "asc" },
  })

  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(await hideProjectAddresses(userId, {
          taskId,
          comments: comments.map((comment: any) => ({
            id: comment.id,
            content: comment.content,
            type: comment.type,
            createdAt: comment.createdAt,
            author: comment.author,
          })),
        })),
      },
    ],
  }
}

module.exports = { addComment, getTaskComments }
export {}
