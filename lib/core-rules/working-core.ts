/**
 * What a Doing card says about who is on it, asked of astrid-core's `rows` door (ADEV-722).
 *
 * The core owns the age (`ageLabel`, against the answer's `now`) and the "is this still going"
 * rule; this only puts the server's `working` in the shape core reads and hands back the three
 * things the card draws. No age, liveness or agent decision is re-derived here.
 */
import type { Task } from '@/types/task'

export interface WorkingLine {
  ageLabel: string | null
  live: boolean
  commentId: string | null
}

/** Core reads `working.agent`; the wire carries `agentName`. The name is never drawn, but core wants one. */
function toCoreTask(task: Task): Record<string, unknown> | null {
  const working = task.working
  if (!working) return null
  return {
    id: task.id,
    title: task.title ?? '',
    completed: !!task.completed,
    statusRole: task.statusRole ?? null,
    working: {
      agent: { id: task.assigneeId ?? 'agent', name: working.agentName || 'Agent' },
      device: working.device ?? null,
      session: working.session ?? null,
      sessionUrl: working.sessionUrl ?? null,
      since: working.since,
      live: working.live,
      heartbeatAt: working.heartbeatAt ?? null,
      commentId: working.commentId ?? null,
    },
  }
}

type RowsReply = {
  ok: boolean
  value?: { rows?: Array<{ working?: { ageLabel?: string | null; live?: boolean; commentId?: string | null } | null }> }
}

/** Core's `working` for this card, or null when it is not a worked Doing card or core cannot answer. Never throws. */
export function coreWorkingLine(runJson: (request: string) => string, task: Task, now: Date): WorkingLine | null {
  const coreTask = toCoreTask(task)
  if (!coreTask) return null
  try {
    const reply = JSON.parse(
      runJson(JSON.stringify({ kind: 'rows', tasks: [coreTask], lists: [], now: now.toISOString() })),
    ) as RowsReply
    const working = reply.ok ? reply.value?.rows?.[0]?.working : null
    if (!working) return null
    return { ageLabel: working.ageLabel ?? null, live: working.live === true, commentId: working.commentId ?? null }
  } catch {
    return null
  }
}
