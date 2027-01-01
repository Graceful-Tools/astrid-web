/**
 * What an owner sets on their own agent (ADEV-1378): which tool it is, what it is called, its photo,
 * and, by list and by project, who may give it work. The routes keep their auth and envelope; this holds the
 * writes. What a name or kind may be: lib/custom-agents/agent-profile.ts.
 */
import { CUSTOM_AGENT_IMAGE, agentKindImage, parseAgentKind, parseAgentName } from '@/lib/custom-agents/agent-profile'
import {
  WORK_FROM,
  agentDisplayName,
  isAgentKind,
  isWorkFrom,
  type AgentKind,
  type PersonalAgentRow,
  type WorkFrom,
} from '@/lib/custom-agents/personal-agent'
import { prisma } from '@/lib/prisma'

export interface AgentListSetting { id: string; name: string; workFrom: WorkFrom }

/** The lists each agent is on, and who may give it work there. */
export async function agentLists(agentIds: string[]): Promise<Map<string, AgentListSetting[]>> {
  const rows = agentIds.length === 0 ? [] : await prisma.listMember.findMany({
    where: { userId: { in: agentIds } },
    select: { userId: true, agentWorkFrom: true, list: { select: { id: true, name: true } } },
    orderBy: { createdAt: 'asc' },
  })
  return settingsByAgent(rows.map(row => ({ ...row, place: row.list })))
}

/** The projects each agent is in, and who may give it work on their lists (ADEV-1683). */
export async function agentProjects(agentIds: string[]): Promise<Map<string, AgentListSetting[]>> {
  const rows = agentIds.length === 0 ? [] : await prisma.projectMember.findMany({
    where: { userId: { in: agentIds } },
    select: { userId: true, agentWorkFrom: true, project: { select: { id: true, name: true } } },
    orderBy: { createdAt: 'asc' },
  })
  return settingsByAgent(rows.map(row => ({ ...row, place: row.project })))
}

function settingsByAgent(rows: Array<{ userId: string; agentWorkFrom: string; place: { id: string; name: string } }>) {
  const settings = new Map<string, AgentListSetting[]>()
  for (const { userId, agentWorkFrom, place } of rows) {
    const setting = { id: place.id, name: place.name, workFrom: isWorkFrom(agentWorkFrom) ? agentWorkFrom : 'onlyMe' as const }
    settings.set(userId, [...(settings.get(userId) ?? []), setting])
  }
  return settings
}

export type AgentProfileResult =
  | { ok: true; name: string | null; image: string | null }
  | { ok: false; status: 400; error: string }

const bad = (error: string): AgentProfileResult => ({ ok: false, status: 400, error })

/** Apply the owner's changes. Everything is checked before anything is written. */
export async function updateAgentProfile(
  agent: PersonalAgentRow & { image: string | null },
  body: Record<string, unknown>,
  owner: { locale?: string | null },
): Promise<AgentProfileResult> {
  const data: { image?: string; name?: string; agentKind?: string; agentChosenName?: string | null } = {}

  if (body.kind !== undefined) {
    const kind = parseAgentKind(body.kind)
    if (!kind.ok) return bad(kind.error)
    data.agentKind = kind.value
    // A photo its owner set stays; the tool's own icon follows the tool.
    if (!agent.image || agent.image === CUSTOM_AGENT_IMAGE || agent.image.startsWith('/api/v1/agent-icon/')) data.image = agentKindImage(kind.value)
  }
  if (body.name !== undefined) {
    const name = parseAgentName(body.name)
    if (!name.ok) return bad(name.error)
    data.agentChosenName = name.value
    // Without a kind the name it was registered with would come back.
    if (!agent.agentKind) data.agentKind ??= 'custom'
  }
  if (body.image !== undefined) {
    if (body.image !== null && typeof body.image !== 'string') return bad('image must be a URL, or null')
    const kind = data.agentKind ?? agent.agentKind
    data.image = body.image || agentKindImage(isAgentKind(kind) ? (kind as AgentKind) : 'custom')
  }
  if (data.agentKind !== undefined || data.agentChosenName !== undefined) {
    data.name = await agentDisplayName({ ...agent, ...data }, owner.locale)
  }

  const workFrom = body.workFrom === undefined ? [] : await parseWorkFrom(agent.id, body.workFrom, 'list')
  if (typeof workFrom === 'string') return bad(workFrom)
  const projectWorkFrom = body.projectWorkFrom === undefined ? [] : await parseWorkFrom(agent.id, body.projectWorkFrom, 'project')
  if (typeof projectWorkFrom === 'string') return bad(projectWorkFrom)
  if (Object.keys(data).length + workFrom.length + projectWorkFrom.length === 0) return bad('No valid fields to update')

  await prisma.$transaction([
    ...(Object.keys(data).length > 0 ? [prisma.user.update({ where: { id: agent.id }, data })] : []),
    ...workFrom.map(([listId, agentWorkFrom]) =>
      prisma.listMember.updateMany({ where: { listId, userId: agent.id }, data: { agentWorkFrom } })),
    ...projectWorkFrom.map(([projectId, agentWorkFrom]) =>
      prisma.projectMember.updateMany({ where: { projectId, userId: agent.id }, data: { agentWorkFrom } })),
  ])
  return { ok: true, name: data.name ?? agent.name, image: data.image ?? agent.image }
}

/**
 * `{ [listId]: "onlyMe" | "everyoneOnList" }`, for lists the agent has a seat on, or the same by
 * project id for projects it is in; or what is wrong with it.
 */
async function parseWorkFrom(agentId: string, value: unknown, place: 'list' | 'project'): Promise<Array<[string, WorkFrom]> | string> {
  const field = place === 'list' ? 'workFrom' : 'projectWorkFrom'
  if (!value || typeof value !== 'object' || Array.isArray(value)) return `${field} must be an object of ${place} id to choice`
  const entries = Object.entries(value)
  if (!entries.every((entry): entry is [string, WorkFrom] => isWorkFrom(entry[1]))) return `${field} must be one of: ${WORK_FROM.join(', ')}`
  const ids = entries.map(([id]) => id)
  const on = place === 'list'
    ? await prisma.listMember.count({ where: { userId: agentId, listId: { in: ids } } })
    : await prisma.projectMember.count({ where: { userId: agentId, projectId: { in: ids } } })
  return on === entries.length ? entries : `${field} names a ${place} this agent is not ${place === 'list' ? 'on' : 'in'}`
}
