import { describe, it, expect, vi } from 'vitest'

/**
 * MCP SSE Integration Test
 *
 * This test validates that MCP operations trigger appropriate SSE events.
 * It's designed to test the core functionality without complex mocking.
 *
 * Note: MCP operations have been refactored into handler modules in
 * app/api/mcp/operations/handlers/. Tests check both route.ts and handlers.
 */

describe('MCP SSE Integration - Core Functionality', () => {
  it('broadcasts list_deleted from the shared list service, never from a handler', async () => {
    const { readFileSync, readdirSync } = await import('node:fs')
    const { join } = await import('node:path')
    const handlers = join(process.cwd(), 'app/api/mcp/operations/handlers')
    for (const file of readdirSync(handlers).filter(name => name.endsWith('.ts'))) {
      expect(readFileSync(join(handlers, file), 'utf8'), file).not.toContain('broadcastToUsers(')
    }
    expect(readFileSync(join(process.cwd(), 'services/list-update.service.ts'), 'utf8')).toContain("type: 'list_deleted'")

    // No verb broadcasts from the handlers any more, and that is the point
    // of epic 9dedd8aa rather than a gap in coverage.
    //
    // List update and delete moved into services/list-update.service.ts
    // (ADEV-1469): delete because this handler read its audience after the
    // list was gone and told nobody, update because it told nobody at all.
    // tests/integration/postgres/list-mutations-parity-adev-1469.test.ts
    // runs both through REST and MCP and counts who hears.
    //
    // Task create/update/delete moved into services/task.service.ts — delete
    // because two of the four surfaces skipped the deletion tombstone, create
    // because the MCP surfaces minted no identifier and posted no creation
    // comment, update because they stamped no completion, cleared no board
    // status and killed repeating series outright.
    //
    // Comment create/delete moved into services/comment.service.ts — create
    // because this handler broadcast the event and then fired NO post-comment
    // side effects (an @-mention posted through MCP notified nobody and "ship
    // it" was never detected), delete because this handler kept an AI-agent
    // deleter in its own audience and sent a different payload than v1.
    //
    // Both are covered by tests/services/*-parity.test.ts, which assert the
    // BEHAVIOUR across every surface rather than the presence of a string in
    // one file. This test checks WHERE the strings live, and they moved on
    // purpose.
  })

  it('resolves a list\'s SSE audience from its listMembers rows', async () => {
    const { prisma } = await import('@/lib/prisma')
    const { getListMemberIdsByListId } = await import('@/app/api/mcp/operations/handlers/shared')
    const findFirst = vi.mocked(prisma.taskList.findFirst)

    findFirst.mockResolvedValueOnce({
      id: 'list-1',
      listMembers: [
        { userId: 'u-admin', role: 'admin', user: { id: 'u-admin', email: 'a@example.com' } },
        { userId: 'u-member', role: 'member', user: null },
        { userId: 'u-admin', role: 'admin', user: { id: 'u-admin', email: 'a@example.com' } },
      ],
    } as never)
    expect(await getListMemberIdsByListId('list-1')).toEqual(['u-admin', 'u-member'])
    expect(findFirst).toHaveBeenLastCalledWith(expect.objectContaining({ where: { id: 'list-1' } }))

    findFirst.mockResolvedValueOnce(null)
    expect(await getListMemberIdsByListId('missing')).toEqual([])
  })

  it('includes the list owner, who has no listMembers row, in the audience (AWTD-1348)', async () => {
    const { prisma } = await import('@/lib/prisma')
    const { getListMemberIdsByListId } = await import('@/app/api/mcp/operations/handlers/shared')

    // The shape the query returns: scalar ownerId, no `owner` relation.
    vi.mocked(prisma.taskList.findFirst).mockResolvedValueOnce({
      id: 'list-1',
      ownerId: 'u-owner',
      listMembers: [{ userId: 'u-member', role: 'member', user: null }],
    } as never)

    expect(await getListMemberIdsByListId('list-1')).toEqual(['u-owner', 'u-member'])
  })

  it('broadcasts task_created from the shared create service', async () => {
    // The MCP handlers no longer broadcast this themselves — they call
    // services/task.service.ts, which is also what finally gave them the
    // AST-nnn identifier, the creation comment and the manual-sort entry they
    // had always been missing (epic 9dedd8aa).
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const service = readFileSync(join(process.cwd(), 'services/task.service.ts'), 'utf8')
    // The broadcasts themselves moved next door (AWTD-1040, size ratchet).
    const broadcast = readFileSync(join(process.cwd(), 'services/task-create-broadcast.ts'), 'utf8')

    expect(service).toContain('broadcastTaskCreated(')
    expect(broadcast).toContain('task_created')
    expect(broadcast).toContain('broadcastToUsers')
    expect(service).toContain('recordTaskCreationComment')
  })

  it('broadcasts task_updated from the shared update service', async () => {
    // The MCP handlers no longer broadcast this themselves — they call
    // services/task.service.ts, which is also what finally gave them the
    // completion stamp, the board-status clearing and the repeating
    // roll-forward they had never had (epic 9dedd8aa).
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const service = readFileSync(join(process.cwd(), 'services/task.service.ts'), 'utf8')

    // Reminders are rescheduled after the response by the task-updated job the
    // service queues (AWTD-1462).
    const deferred = readFileSync(join(process.cwd(), 'services/task-update-deferred-effects.ts'), 'utf8')

    // The event itself moved to its own module (AWTD-1497, size ratchet).
    const broadcast = readFileSync(join(process.cwd(), 'services/task-update-broadcast.ts'), 'utf8')

    expect(service).toContain('broadcastTaskUpdated')
    expect(broadcast).toContain('task_updated')
    expect(service).toContain('resolveRepeatingTaskCompletion')
    expect(service).toContain('enqueueTaskUpdatedEffects')
    expect(deferred).toContain('rescheduleRemindersForUpdate')
  })

  it('broadcasts task_deleted from the shared delete service', async () => {
    // The MCP handlers no longer broadcast this themselves — they call
    // services/task.service.ts, which is also what finally gave them the
    // deletion tombstone they had always been missing (epic 9dedd8aa).
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const service = readFileSync(join(process.cwd(), 'services/task.service.ts'), 'utf8')
    // The event itself moved to its own module (AWTD-1497, size ratchet).
    const broadcast = readFileSync(join(process.cwd(), 'services/task-delete-broadcast.ts'), 'utf8')

    expect(service).toContain('broadcastTaskDeleted')
    expect(service).toContain('recordDeletion')
    expect(broadcast).toContain('task_deleted')
    expect(broadcast).toContain('broadcastToUsers')
  })
})