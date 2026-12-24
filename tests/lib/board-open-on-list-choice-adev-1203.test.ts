import { shouldOpenBoardOnListChoice } from '@/lib/board-mode-transition'

// ADEV-1203: phone and tablet open a project's list on its board; desktop keeps the last view.
const base = { pending: true, hasProjectBoard: true, isWideLayout: false, hasSelectedTask: false }

describe('shouldOpenBoardOnListChoice (ADEV-1203)', () => {
  it('opens the board for a project list on phone and tablet', () => {
    expect(shouldOpenBoardOnListChoice(base)).toBe(true)
  })

  it('leaves desktop as it is', () => {
    expect(shouldOpenBoardOnListChoice({ ...base, isWideLayout: true })).toBe(false)
  })

  it('opens rows for a list that is not in a project', () => {
    expect(shouldOpenBoardOnListChoice({ ...base, hasProjectBoard: false })).toBe(false)
  })

  it('lets a link that names a task open its details', () => {
    expect(shouldOpenBoardOnListChoice({ ...base, hasSelectedTask: true })).toBe(false)
  })

  it('does not fight a person who switched back to rows', () => {
    expect(shouldOpenBoardOnListChoice({ ...base, pending: false })).toBe(false)
  })
})
