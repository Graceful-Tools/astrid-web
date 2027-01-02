import { prisma } from '@/lib/prisma'
import { DEFAULT_LIST_COLOR } from '@/lib/brand/colors'
import { importRequestId } from '@/lib/importers/dedup'
import {
  IMPORT_SAMPLE_SIZE,
  MAX_IMPORT_ROWS,
  parseImport,
  type ImportCommitResult,
  type ImportFormat,
  type ImportPlan,
  type ImportRow,
} from '@/lib/importers'
import { isWholeDay } from '@/lib/importers/parse-fields'
import { afterListCreated } from '@/services/list-update.service'
import { createTaskWithSideEffects } from '@/services/task.service'

/**
 * Bring tasks in from a Linear export or a plain CSV (ADEV-715).
 *
 * Lists: a name is matched (case-insensitively) against the regular lists the caller
 * owns; no match means a new private list, created only on commit. Assignees: matched
 * by email or name against the caller and the members of the lists the task lands in,
 * which is exactly who v1's create rule lets be assigned. Anyone else is reported and
 * the task is imported unassigned.
 */

export type ImportOutcome =
  | { ok: true; plan: ImportPlan }
  | { ok: false; status: 400 | 413; error: string }

interface Prepared {
  rows: ImportRow[]
  requestIds: string[]
  existingLists: Map<string, { id: string; name: string; people: Array<{ id: string; email: string | null; name: string | null }> }>
  plan: ImportPlan
  assigneeFor: Map<number, string>
}

const key = (s: string) => s.trim().toLowerCase()

async function prepare(userId: string, format: ImportFormat, content: string): Promise<Prepared | { error: string; status: 400 | 413 }> {
  const parsed = parseImport(format, content)
  if (parsed.rows.length > MAX_IMPORT_ROWS) {
    return { status: 413, error: `Import at most ${MAX_IMPORT_ROWS} rows at a time; this file has ${parsed.rows.length}.` }
  }
  if (parsed.rows.length === 0) {
    return { status: 400, error: parsed.warnings[0] ?? 'The file has no tasks to import.' }
  }

  const wanted = [...new Set(parsed.rows.flatMap(r => r.lists.map(key)))]
  const owned = wanted.length
    ? await prisma.taskList.findMany({
        where: { ownerId: userId, listType: 'regular', isVirtual: false },
        select: {
          id: true,
          name: true,
          owner: { select: { id: true, email: true, name: true } },
          listMembers: { select: { user: { select: { id: true, email: true, name: true } } } },
          // On the list through its project, so they can be assigned too (ADEV-1580).
          project: {
            select: {
              owner: { select: { id: true, email: true, name: true } },
              members: { select: { user: { select: { id: true, email: true, name: true } } } },
            },
          },
        },
      })
    : []
  const existingLists: Prepared['existingLists'] = new Map()
  for (const list of owned) {
    if (!wanted.includes(key(list.name)) || existingLists.has(key(list.name))) continue
    const inProject = list.project ? [list.project.owner, ...list.project.members.map(m => m.user)] : []
    // Somebody outside the project knows its people by name only. Matching an address would tell
    // them whether a guessed one is right (docs/specs/PROJECT_MEMBERSHIP.md, rule R9).
    const mayMatchEmail = inProject.some(person => person.id === userId)
    const people = [
      list.owner,
      ...list.listMembers.map(m => m.user),
      ...inProject.map(person => (mayMatchEmail ? person : { ...person, email: null })),
    ].filter(Boolean)
    existingLists.set(key(list.name), { id: list.id, name: list.name, people })
  }

  const self = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, email: true, name: true } })
  const requestIds = parsed.rows.map(r => importRequestId(userId, format, r))
  const already = new Set(
    (
      await prisma.task.findMany({
        where: { clientRequestId: { in: requestIds } },
        select: { clientRequestId: true },
      })
    ).map(t => t.clientRequestId),
  )

  // The rows that become new tasks. Everything the plan promises is counted from these, so a
  // re-run does not announce (or create) a list for tasks that are already here (ADEV-1733).
  const warnings = [...parsed.warnings]
  const fresh: ImportRow[] = []
  const taken = new Set(already)
  parsed.rows.forEach((row, i) => {
    if (!taken.has(requestIds[i])) fresh.push(row)
    else if (!already.has(requestIds[i])) {
      warnings.push(`Row ${row.line}: the same as an earlier row, so it is imported once.`)
    }
    taken.add(requestIds[i])
  })

  const unmatched = new Set<string>()
  const assigneeFor = new Map<number, string>()
  for (const row of fresh) {
    if (!row.assignee) continue
    const people = [
      ...(self ? [self] : []),
      ...row.lists.flatMap(name => existingLists.get(key(name))?.people ?? []),
    ]
    const wantedPerson = key(row.assignee)
    const person = people.find(p => (p.email && key(p.email) === wantedPerson) || (p.name && key(p.name) === wantedPerson))
    if (person) assigneeFor.set(row.line, person.id)
    else unmatched.add(row.assignee)
  }

  const newLists = new Map<string, string>()
  for (const name of fresh.flatMap(r => r.lists)) {
    if (!existingLists.has(key(name)) && !newLists.has(key(name))) newLists.set(key(name), name)
  }
  const listsToCreate = [...newLists.values()]
  const alreadyImported = requestIds.filter(id => already.has(id)).length

  return {
    rows: parsed.rows,
    requestIds,
    existingLists,
    assigneeFor,
    plan: {
      format,
      total: parsed.rows.length,
      alreadyImported,
      toCreate: fresh.length,
      sampleTitles: fresh.slice(0, IMPORT_SAMPLE_SIZE).map(r => r.title),
      listsToCreate,
      listsExisting: [...existingLists.values()].map(l => l.name),
      unmatchedAssignees: [...unmatched],
      warnings,
    },
  }
}

/** Dry run: everything the commit would do, written nowhere. */
export async function previewImport(userId: string, format: ImportFormat, content: string): Promise<ImportOutcome> {
  const prepared = await prepare(userId, format, content)
  return 'error' in prepared ? { ok: false, status: prepared.status, error: prepared.error } : { ok: true, plan: prepared.plan }
}

export async function commitImport(
  userId: string,
  format: ImportFormat,
  content: string,
): Promise<{ ok: true; result: ImportCommitResult } | { ok: false; status: 400 | 413; error: string }> {
  const prepared = await prepare(userId, format, content)
  if ('error' in prepared) return { ok: false, status: prepared.status, error: prepared.error }

  const listIds = new Map([...prepared.existingLists].map(([k, l]) => [k, l.id]))
  for (const name of prepared.plan.listsToCreate) {
    const list = await prisma.taskList.create({
      data: { name, color: DEFAULT_LIST_COLOR, privacy: 'PRIVATE', ownerId: userId },
      select: { id: true },
    })
    listIds.set(key(name), list.id)
    await afterListCreated({ listId: list.id, actor: { id: userId } })
  }

  let created = 0
  const failed: ImportCommitResult['failed'] = []
  for (const [i, row] of prepared.rows.entries()) {
    const result = await createTaskWithSideEffects({
      input: {
        title: row.title,
        description: row.description,
        priority: row.priority,
        listIds: row.lists.map(name => listIds.get(key(name))).filter((id): id is string => !!id),
        assigneeId: prepared.assigneeFor.get(row.line) ?? null,
        dueDateTime: row.dueDate,
        // A date written without a time is that day, not midnight in London: with a time it
        // showed as the evening before west of it (ADEV-1733).
        isAllDay: isWholeDay(row.dueDate),
        completed: row.completed,
        clientRequestId: prepared.requestIds[i],
      },
      actorId: userId,
      requireAssigneeListMembership: true,
      quietAssignee: true,
    })
    if (!result.ok) failed.push({ line: row.line, error: result.error })
    else if (!result.idempotent) created++
  }

  return { ok: true, result: { ...prepared.plan, created, failed } }
}
