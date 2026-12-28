/**
 * ADEV-1425: the ship bot keeps the comments its lane sweeps read, but never lands a PR on a kept
 * copy, and logs in once per process. land-and-deploy.ts runs `main()` at import, so this reads it.
 */
import { readFileSync } from 'fs'
import { describe, expect, it } from 'vitest'

const source = readFileSync('scripts/land-and-deploy.ts', 'utf8')

function between(from: string, to: string): string {
  const start = source.indexOf(from)
  const end = source.indexOf(to, start)
  if (start === -1 || end === -1) throw new Error(`land-and-deploy.ts no longer has ${start === -1 ? from : to}`)
  return source.slice(start, end)
}

describe('ADEV-1425: the ship bot', () => {
  it('ADEV-1425: logs in through one client that keeps its token', () => {
    expect(source).not.toContain('/api/v1/oauth/token')
    expect(source.match(/scriptClient\(\{/g)).toHaveLength(1)
  })

  it.each([
    ['web', 'async function openPullRequests', '/** `gh` against the core repo'],
    ['core', '  for (const pr of listed) {', '  for (const { pr, reason, task } of coreRework)'],
  ])('ADEV-1425: reads the handoff live for each %s PR it may land', (_repo, from, to) => {
    const decides = between(from, to)
    expect(decides).toContain('await fetch(`${API}/api/v1/tasks/${task.id}/comments`')
    expect(decides).not.toMatch(/laneReader|commentCache/)
  })
})
