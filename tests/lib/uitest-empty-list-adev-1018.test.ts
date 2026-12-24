/**
 * ADEV-1018: the parity check compares the empty state of a list in the apps and on web, so a
 * minted run needs a list that holds nothing.
 */
import { describe, it, expect } from 'vitest'
import { mintUITestRun, type RawDb } from '@/lib/uitest-run-accounts'

/** Records the lists a mint inserts and the list each task is put on. */
function recordingDb() {
  const lists: Array<{ id: string; name: string; ownerId: string }> = []
  const taskListIds: string[] = []
  const db = {
    $queryRawUnsafe: async () => [],
    $executeRawUnsafe: async (query: string, ...values: unknown[]) => {
      if (query.includes('INSERT INTO "TaskList"')) {
        lists.push({ id: String(values[0]), name: String(values[1]), ownerId: String(values[3]) })
      }
      if (query.includes('INSERT INTO "_TaskToTaskList"')) taskListIds.push(String(values[1]))
      return 1
    },
  } as unknown as RawDb
  return { db, lists, taskListIds }
}

describe('ADEV-1018: a minted run has an empty list', () => {
  it('seeds a list the run user owns and puts no task on it', async () => {
    const { db, lists, taskListIds } = recordingDb()
    const run = await mintUITestRun(db, 'r1')

    expect(lists).toContainEqual({
      id: run.lists.empty.id, name: run.lists.empty.name, ownerId: run.user.id,
    })
    expect(taskListIds).toContain(run.lists.main.id)
    expect(taskListIds).not.toContain(run.lists.empty.id)
  })

  it('sorts after the other lists, so a test that opens the first list still finds tasks', async () => {
    const { db, lists } = recordingDb()
    const run = await mintUITestRun(db, 'r1')

    const names = lists.map(list => list.name)
    expect([...names].sort((a, b) => a.localeCompare(b)).at(-1)).toBe(run.lists.empty.name)
    expect(names.at(-1)).toBe(run.lists.empty.name)
  })
})
