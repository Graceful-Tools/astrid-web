/**
 * What an owner sets on their own agent (ADEV-1378): which tool it is, what it is called, its photo,
 * and, list by list, who may give it work. The routes keep their auth and envelope; this holds the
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
  const lists = new Map<string, AgentListSetting[]>()
  for (const row of rows) {
    const setting = { id: row.list.id, name: row.list.name, workFrom: isWorkFrom(row.agentWorkFrom) ? row.agentWorkFrom : 'onlyMe' as const }
    lists.set(row.userId, [...(lists.get(row.userId) ?? []), setting])
  }
  return lists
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

  const workFrom = body.workFrom === undefined ? [] : await parseWorkFrom(agent.id, body.workFrom)
  if (typeof workFrom === 'string') return bad(workFrom)
  if (Object.keys(data).length === 0 && workFrom.length === 0) return bad('No valid fields to update')

  await prisma.$transaction([
    ...(Object.keys(data).length > 0 ? [prisma.user.update({ where: { id: agent.id }, data })] : []),
    ...workFrom.map(([listId, agentWorkFrom]) =>
      prisma.listMember.updateMany({ where: { listId, userId: agent.id }, data: { agentWorkFrom } })),
  ])
  return { ok: true, name: data.name ?? agent.name, image: data.image ?? agent.image }
}

/** `{ [listId]: "onlyMe" | "everyoneOnList" }`, for lists the agent is on; or what is wrong with it. */
async function parseWorkFrom(agentId: string, value: unknown): Promise<Array<[string, WorkFrom]> | string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'workFrom must be an object of list id to choice'
  const entries = Object.entries(value)
  if (!entries.every((entry): entry is [string, WorkFrom] => isWorkFrom(entry[1]))) return `workFrom must be one of: ${WORK_FROM.join(', ')}`
  const on = await prisma.listMember.count({ where: { userId: agentId, listId: { in: entries.map(([id]) => id) } } })
  return on === entries.length ? entries : 'workFrom names a list this agent is not on'
}
