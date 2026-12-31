/**
 * What every project-member route does around its one service call (ADEV-1581): the gate, the actor,
 * and a refusal as `{ error, code }` with its own status. A failure that is not a refusal says
 * nothing about itself.
 */
import { NextResponse } from 'next/server'
import type { AuthContext } from '@/lib/api-auth-middleware'
import { createLogger } from '@/lib/logger'
import { projectMembersGate } from '@/lib/project-members'
import type { MemberActor } from '@/services/list-member.service'
import { ProjectPeopleRefusal } from '@/services/project-member.service'

const log = createLogger('v1.projects.members')

export function projectPeopleRefusalResponse(error: ProjectPeopleRefusal): NextResponse {
  return NextResponse.json(
    { error: error.message, code: error.code },
    {
      status: error.status,
      ...(error.retryAfterSeconds ? { headers: { 'Retry-After': String(error.retryAfterSeconds) } } : {}),
    },
  )
}

export async function projectMemberRoute(
  auth: AuthContext,
  run: (actor: MemberActor) => Promise<object>,
): Promise<NextResponse> {
  const gated = await projectMembersGate(auth.userId)
  if (gated) return gated
  try {
    const answer = await run({ id: auth.userId, name: auth.user?.name, email: auth.user?.email })
    return NextResponse.json(
      { ...answer, meta: { apiVersion: 'v1', authSource: auth.source } },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (error) {
    if (error instanceof ProjectPeopleRefusal) return projectPeopleRefusalResponse(error)
    log.error({ err: error }, 'Project member request failed')
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

/** The request's JSON object, or an empty one: the service refuses what is missing from it. */
export async function jsonBody(req: Request): Promise<Record<string, unknown>> {
  const body: unknown = await req.json().catch(() => null)
  return body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
}
