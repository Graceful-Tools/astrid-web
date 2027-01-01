/**
 * ADEV-1428: every live connection was held for the full 285 seconds, whoever had left, because
 * Vercel only tells a function about a hang-up when vercel.json opts it in.
 *
 * Vercel uses the FIRST entry that matches a file: production ran /api/sse under the 30 s
 * `app/api/**` entry while its own entry stood below it (task 0f544a13).
 */
import { describe, expect, it } from 'vitest'
import fs from 'fs'
import path from 'path'

const functions: Record<string, { maxDuration?: number; supportsCancellation?: boolean }> =
  JSON.parse(fs.readFileSync('vercel.json', 'utf8')).functions
const settingsFor = (file: string) => Object.entries(functions).find(([glob]) => path.matchesGlob(file, glob))?.[1]

describe('the server hears a client hang up (ADEV-1428)', () => {
  it.each(['app/api/sse/route.ts', 'app/api/v1/sse/route.ts', 'app/api/v1/agent/events/route.ts'])('%s', file => {
    expect(settingsFor(file)).toEqual({ maxDuration: 300, supportsCancellation: true })
  })

  it('but a hang-up can stop nothing that writes halfway', () => {
    for (const file of ['app/api/v1/tasks/route.ts', 'pages/api/mcp/index.ts']) {
      expect(settingsFor(file)?.supportsCancellation).toBeUndefined()
    }
  })
})
