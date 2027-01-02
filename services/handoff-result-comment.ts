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
 * Access: the comment is stored once and read by everybody on the source, so it names the half,
 * lists its files and quotes it only when ALL of them can open the half (`everyReaderCanOpen`), not
 * just the holder (ADEV-1628). Otherwise it says only that the half is complete and how many files
 * it carries. A reader who can open the half still finds it among the source's blockers, which
 * are filtered per reader (`getBlockersForTask`).
 */

import { getPrisma8 } from '@/lib/prisma8'
import { createLogger } from '@/lib/logger'
import { HANDOFF_RESULT_PREFIX } from '@/lib/task-needs'
import { defuse, quoteUntrusted } from '@/lib/untrusted-quote'
import { everyReaderCanOpen } from '@/services/task-access'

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

/** The comment's text. `readableByAll`: everybody who reads the source can open the half. */
function renderHandoffResultComment(args: {
  half: { identifier: string | null; title: string }
  readableByAll: boolean
  files: HalfFile[]
  lastComment: string | null
}): string {
  const { half } = args
  if (!args.readableByAll) {
    const count = args.files.length
    const carries = count > 0 ? ` It carries ${count} attachment${count === 1 ? '' : 's'}.` : ''
    return [
      `${HANDOFF_RESULT_PREFIX} the other half of this task is complete.${carries}`,
      '',
      'Not everybody who can read this task can open that one, so its details are not shown here. If you have access to it, open it from the tasks this one was waiting on (`blockedBy`).',
    ].join('\n')
  }

  const name = half.identifier ? `${half.identifier} — ${oneLine(half.title)}` : oneLine(half.title)
  const lines = [`${HANDOFF_RESULT_PREFIX} the other half, ${name}, is complete.`]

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
      const db = await getPrisma8()
      const { or } = await import('@prisma/orm-postgres/orm-client')
      const half = await db.orm.public.Task.where({ id: halfId }).select('id', 'identifier', 'title', 'completed').first()
      if (!half?.completed) continue

      const files: HalfFile[] = await db.orm.public.SecureFile
        .where(file => or(file.taskId.eq(halfId), file.comment.some({ taskId: halfId })))
        .select('id', 'originalName')
        .orderBy(file => file.createdAt.asc())
        .all()
      const readableByAll = await everyReaderCanOpen({ taskId: sourceTaskId, otherTaskId: halfId, alsoReading: [holderId] })
      const last = readableByAll
        ? await db.orm.public.Comment
            .where({ taskId: halfId })
            .where(comment => comment.authorId.isNotNull())
            .orderBy(comment => comment.createdAt.desc())
            .select('content')
            .first()
        : null

      await db.orm.public.Comment.create({
        taskId: sourceTaskId,
        authorId: null,
        type: 'TEXT',
        content: renderHandoffResultComment({
          half,
          readableByAll,
          files,
          lastComment: last?.content ?? null,
        }),
      })
    } catch (err) {
      log.error({ err, sourceTaskId, halfId }, 'Failed to post the handoff result on the woken source')
    }
  }
}
