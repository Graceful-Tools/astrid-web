import { createScriptPrisma } from '../../scripts/lib/script-prisma'

/** Put someone in a project. No v1 route does that, so it is written to the test database. */
export async function joinProject(projectId: string, email: string) {
  const prisma = createScriptPrisma({ url: process.env.TEST_DATABASE_URL })
  try {
    const { id: userId } = await prisma.user.findUniqueOrThrow({ where: { email } })
    await prisma.projectMember.create({ data: { projectId, userId, role: 'member' } })
  } finally {
    await prisma.$disconnect()
  }
}
