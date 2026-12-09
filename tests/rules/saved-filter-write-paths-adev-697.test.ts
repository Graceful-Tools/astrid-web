/**
 * ADEV-697 (rule 5 of ADEV-694): sharing a saved filter shares its definition, never a task.
 *
 * Saved filters take members now, so a task connected to one would reach every member. The
 * guard is that no write path connects a task to a saved filter. The paths that write task-list
 * membership are few, and each one drops `isVirtual` lists itself; this ratchet fails when a new
 * one appears, so its author has to say how it keeps saved filters out.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = join(__dirname, '..', '..')
const SCANNED = ['app', 'lib', 'services', 'mcp', 'hooks']

/** Every file that writes a task <-> list membership, with how it keeps saved filters out. */
const MEMBERSHIP_WRITERS: Record<string, string> = {
  'services/task.service.ts': 'create and update both filter `isVirtual` lists out of the ids they connect',
  'services/task-list-membership.ts': 'writes only the ids task.service.ts already validated',
  'services/task-bulk-create.ts': 'copy and batch copy: drops `isVirtual` lists when it loads the targets',
  'services/github-projects.service.ts': 'connects only the GitHub board list the sync itself made',
}

const WRITE = /(?:\blists|\btasks)\s*:\s*\{\s*(?:connect|set)\b/

function sources(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) out.push(...sources(path))
    else if (/\.(ts|tsx)$/.test(name)) out.push(path)
  }
  return out
}

describe('no write path connects a task to a saved filter (ADEV-697)', () => {
  it('only the known membership writers write task-list membership', () => {
    const writers = SCANNED.flatMap(dir => {
      try {
        return sources(join(ROOT, dir))
      } catch {
        return []
      }
    })
      .filter(file => WRITE.test(readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')))
      .map(file => relative(ROOT, file))
      .sort()

    expect(writers).toEqual(Object.keys(MEMBERSHIP_WRITERS).sort())
  })

  it('the writers that take caller-supplied list ids drop saved filters', () => {
    for (const file of ['services/task.service.ts', 'services/task-bulk-create.ts']) {
      expect(readFileSync(join(ROOT, file), 'utf8'), file).toMatch(/!\s*list\.isVirtual/)
    }
  })
})
