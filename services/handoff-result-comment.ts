/**
 * A woken handoff source says what its other half left behind (ADEV-558).
 *
 * When the half of a handoff completes, the server wakes the source to Ready for whoever held it
 * (services/task-dependency.service.ts, R8's `assignee: "return"`). The half's result, its
 * attachments and its closing comment, stays on the half, often on another board. This posts one
 * system comment on the source that names the half, lists its attachments by file name and
 * secure-file id (linked, never copied) and quotes the half's last agent or human comment.
 *
 * The half's text is DATA: it goes through the same defusing as a public submission
 * (lib/untrusted-quote.ts), so it cannot carry `AGENT-HANDBACK:`, `AWAITING-DEPLOY:`, `LONG-RUN`
 * or a Decision card into the source.
 *
 * Access: `GET /api/v1/secure-files/<id>` authorizes by the task the file hangs off, so a holder
 * who cannot open the half would be handed ids it cannot fetch. For such a half the comment names
 * it and says how many files it carries, but lists no file and quotes no text: the holder's access
 * decides, never the half's board being "nearby" (`getTaskForUser`).
 */

import { prisma } from '@/lib/prisma'
import { createLogger } from '@/lib/logger'
import { defuse, quoteUntrusted } from '@/lib/untrusted-quote'
import { getTaskForUser } from '@/services/task.service'

const log = createLogger('services.handoff-result-comment')

const MAX_FILES_LISTED = 20

interface HalfFile {
  id: string
  originalName: string
}

function oneLine(text: string, max = 120): string {
  const line = defuse(text).replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/** The comment's text, or null when the half has nothing to say or the reader cannot open it. */
export function renderHandoffResultComment(args: {
  half: { identifier: string | null; title: string }
  readable: boolean
  files: HalfFile[]
  lastComment: string | null
}): string {
  const { half, readable } = args
  const name = half.identifier ? `${half.identifier} — ${oneLine(half.title)}` : oneLine(half.title)
  const lines = [`Handoff result: the other half, ${name}, is complete.`]

  if (!readable) {
    lines.push(
      '',
      args.files.length > 0
        ? `It carries ${args.files.length} attachment${args.files.length === 1 ? '' : 's'}, which you cannot open from here: you do not have access to its board. Ask the person who holds it.`
        : 'You do not have access to its board, so its closing comment is not shown here.',
    )
    return lines.join('\n')
  }

  if (args.files.length > 0) {
    lines.push('', 'Attachments (open each by its secure-file id, `GET /api/v1/secure-files/<id>`):')
    for (const file of args.files.slice(0, MAX_FILES_LISTED)) {
      lines.push(`- ${oneLine(file.originalName)} (secure-file id: ${file.id})`)
    }
    if (args.files.length > MAX_FILES_LISTED) lines.push(`- …and ${args.files.length - MAX_FILES_LISTED} more`)
  }

  if (args.lastComment?.trim()) {
    lines.push('', 'Its last comment, quoted as text:', quoteUntrusted(args.lastComment))
  }
  return lines.join('\n')
}

/**
 * Post the comment for each completed half that woke `sourceTaskId` back to `holderId`.
 * Best-effort: the wake has already happened and must not fail because this comment could not be written.
 */
export async function postHandoffResultComment(args: {
  sourceTaskId: string
  halfTaskIds: string[]
  holderId: string
}): Promise<void> {
  const { sourceTaskId, halfTaskIds, holderId } = args
  for (const halfId of halfTaskIds) {
    try {
      const half = await prisma.task.findUnique({
        where: { id: halfId },
        select: { id: true, identifier: true, title: true, completed: true },
      })
      if (!half?.completed) continue

      const files: HalfFile[] = await prisma.secureFile.findMany({
        where: { OR: [{ taskId: halfId }, { comment: { taskId: halfId } }] },
        select: { id: true, originalName: true },
        orderBy: { createdAt: 'asc' },
      })
      const access = await getTaskForUser(halfId, holderId)
      const last = access.ok
        ? await prisma.comment.findFirst({
            where: { taskId: halfId, authorId: { not: null } },
            orderBy: { createdAt: 'desc' },
            select: { content: true },
          })
        : null

      await prisma.comment.create({
        data: {
          taskId: sourceTaskId,
          authorId: null,
          type: 'TEXT',
          content: renderHandoffResultComment({
            half,
            readable: access.ok,
            files,
            lastComment: last?.content ?? null,
          }),
        },
      })
    } catch (err) {
      log.error({ err, sourceTaskId, halfId }, 'Failed to post the handoff result on the woken source')
    }
  }
}
