/**
 * ADEV-1217 — file-ios-task.ts found the iOS board by name, so renaming the board
 * ("Astrid iOS To-do" → "iOS To-do") made every handoff fail. It finds it by id now,
 * and `--help` prints usage instead of being read as a task title.
 */
import { describe, it, expect } from 'vitest'
import { IOS_BOARD_ID, findIosBoard, parseFileIosTaskArgs } from '@/scripts/lib/file-ios-task-args'

describe('ADEV-1217 file-ios-task', () => {
  it('finds the iOS board by id even when its name is not the old one', () => {
    const lists = [
      { id: 'web', name: 'Web To-do' },
      { id: IOS_BOARD_ID, name: 'iOS To-do' },
    ]
    expect(findIosBoard({ lists })?.id).toBe(IOS_BOARD_ID)
    expect(findIosBoard(lists)?.id).toBe(IOS_BOARD_ID)
  })

  it('does not match a list that merely has the old name, and returns null when the board is not visible', () => {
    expect(findIosBoard({ lists: [{ id: 'other', name: 'Astrid iOS To-do' }] })).toBeNull()
    expect(findIosBoard({})).toBeNull()
  })

  it('reads --help and -h as a request for usage, not a title', () => {
    expect(parseFileIosTaskArgs(['--help']).help).toBe(true)
    expect(parseFileIosTaskArgs(['-h']).help).toBe(true)
    expect(parseFileIosTaskArgs(['Fix it', 'why']).help).toBe(false)
  })

  it('parses title, description, flags', () => {
    expect(
      parseFileIosTaskArgs(['T', 'D', '-p', '2', '--from', 'ADEV-1', '--agent', 'claude', '--dry-run']),
    ).toMatchObject({ title: 'T', description: 'D', priority: 2, from: 'ADEV-1', dryRun: true, help: false })
  })
})
