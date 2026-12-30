import { createScriptPrisma } from '../../scripts/lib/script-prisma'

async function seatInDatabase(email: string, write: (prisma: ReturnType<typeof createScriptPrisma>, userId: string) => Promise<unknown>) {
  const prisma = createScriptPrisma({ url: process.env.TEST_DATABASE_URL })
  try {
    const { id: userId } = await prisma.user.findUniqueOrThrow({ where: { email } })
    await write(prisma, userId)
  } finally {
    await prisma.$disconnect()
  }
}

/** Put someone in a project. No v1 route does that, so it is written to the test database. */
export const joinProject = (projectId: string, email: string) =>
  seatInDatabase(email, (prisma, userId) => prisma.projectMember.create({ data: { projectId, userId, role: 'member' } }))

/** Give someone a read-only seat on a list, as a GitHub read collaborator gets. No v1 route offers that role. */
export const seatReader = (listId: string, email: string) =>
  seatInDatabase(email, (prisma, userId) => prisma.listMember.create({ data: { listId, userId, role: 'viewer' } }))
