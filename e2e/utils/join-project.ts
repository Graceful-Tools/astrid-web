import type { APIRequestContext } from '@playwright/test'
import { createScriptPrisma } from '../../scripts/lib/script-prisma'
import { addMember, freshList, postJson } from './v1-seed'

/**
 * Put someone in a project, as its owner does with "The whole project" (ADEV-1582). `request` is the
 * owner's. By id, since adding by address spends the 20 invitations an hour every spec here shares;
 * the API adds by id only somebody the owner already shares a list with, so they share one first.
 */
export async function joinProject(
  request: APIRequestContext,
  projectId: string,
  email: string,
  role: 'member' | 'admin' = 'member',
): Promise<{ id: string }> {
  const shared = await freshList(request, 'Shared before the project')
  const { id: userId } = await addMember(request, shared.id, email)
  const { member } = await postJson<{ member: { user: { id: string } } }>(request, `/api/v1/projects/${projectId}/members`, { userId, role })
  return member.user
}

/** Give someone a read-only seat on a list, as a GitHub read collaborator gets. No v1 route offers that role. */
export async function seatReader(listId: string, email: string): Promise<void> {
  const prisma = createScriptPrisma({ url: process.env.TEST_DATABASE_URL })
  try {
    const { id: userId } = await prisma.user.findUniqueOrThrow({ where: { email } })
    await prisma.listMember.create({ data: { listId, userId, role: 'viewer' } })
  } finally {
    await prisma.$disconnect()
  }
}
