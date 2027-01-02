import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { definedOnly, toJsonColumn } from '@/lib/prisma-values'
import { validateMCPToken } from '@/app/api/mcp/operations/handlers/shared'

const REFUSED = /explicitly `undefined` values are not allowed/
const missing = undefined as unknown as string

describe('a query never filters on a missing value (ADEV-1721)', () => {
  it('refuses a delete whose filter is missing instead of matching every row', async () => {
    await expect(prisma.listInvite.deleteMany({ where: { listId: missing } })).rejects.toThrow(REFUSED)
  })

  it('refuses a read whose filter is missing, a nested one included', async () => {
    await expect(prisma.task.findMany({ where: { lists: { some: { id: missing } } } })).rejects.toThrow(REFUSED)
  })
})

describe('with real rows (ADEV-1721)', () => {
  const run = `strict1721-${process.pid}-${randomUUID()}`
  const scoped = `astrid_mcp_scoped_${run}`
  const general = `astrid_mcp_general_${run}`
  let userId = ''
  let listId = ''

  beforeAll(async () => {
    userId = (await prisma.user.create({ data: { email: `${run}@example.test`, name: 'Strict' } })).id
    listId = (await prisma.taskList.create({ data: { name: 'Strict', color: '#3b82f6', ownerId: userId } })).id
    const shared = { userId, permissions: ['read'], isActive: true }
    await prisma.mCPToken.create({ data: { token: scoped, ...shared, listId } })
    await prisma.mCPToken.create({ data: { token: general, ...shared } })
  })

  afterAll(async () => {
    if (userId) await prisma.user.delete({ where: { id: userId } })
  })

  it('a token made for one list does not pass where no list is named', async () => {
    await expect(validateMCPToken(scoped)).rejects.toThrow(/MCP_TOKEN_INVALID/)
  })

  it('it still passes for its own list, and an account-wide token passes either way', async () => {
    await expect(validateMCPToken(scoped, listId)).resolves.toMatchObject({ userId })
    await expect(validateMCPToken(general)).resolves.toMatchObject({ userId })
    await expect(validateMCPToken(general, listId)).resolves.toMatchObject({ userId })
  })

  it('definedOnly and toJsonColumn write what Prisma 7 used to: absent keys, not nulls', async () => {
    const row = await prisma.analyticsEvent.create({
      data: definedOnly({
        userId,
        eventType: 'SETTINGS_UPDATED' as never,
        platform: 'WEB' as never,
        appVersion: undefined as string | undefined,
        metadata: toJsonColumn({ kept: null, gone: undefined, nested: { gone: undefined, kept: 1 } }),
      }) as never,
    })
    expect(row.appVersion).toBeNull()
    expect(row.metadata).toEqual({ kept: null, nested: { kept: 1 } })
  })
})
