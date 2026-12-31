/**
 * ADEV-1595: cloud workers are told how to open a task's screenshots, and may run the command.
 * The pictures are private, so the folder they land in is never committed or uploaded.
 */
import { execFileSync } from 'child_process'
import { existsSync, readFileSync } from 'fs'
import { createRequire } from 'module'
import { posix } from 'path'
import { describe, expect, it } from 'vitest'

const yaml = createRequire(import.meta.url)('js-yaml')

const WORKFLOW = '.github/workflows/agent-run.yml'
const prompt = readFileSync('.github/agent-run-prompt.md', 'utf8')
const rule = prompt.split('\n\n').find(paragraph => paragraph.includes('ADEV-1595')) ?? ''
/** The top-level folder the prompt's download command saves into. */
const folder = /download-task-attachment\.ts <secureFiles\[\]\.id> ([^/\s`]+)\//.exec(rule)?.[1] ?? ''

interface Step {
  uses?: string
  with?: { path?: string }
}

/** Every path the workflow's artifact and cache steps store on GitHub. */
function storedPaths(): string[] {
  const workflow = yaml.load(readFileSync(WORKFLOW, 'utf8')) as { jobs: Record<string, { steps?: Step[] }> }
  return Object.values(workflow.jobs)
    .flatMap(job => job.steps ?? [])
    .filter(step => /^actions\/(upload-artifact|cache)(\/save)?@/.test(step.uses ?? ''))
    .flatMap(step => (step.with?.path ?? '').split('\n'))
    .map(path => path.trim())
    .filter(Boolean)
}

describe('cloud prompt: task screenshots (ADEV-1595)', () => {
  it('names the download script, before the strategy comment', () => {
    expect(rule).toContain('npx tsx scripts/download-task-attachment.ts <secureFiles[].id>')
    expect(rule).toMatch(/before your strategy comment/i)
  })

  it('names a script that exists and that the runner allows', () => {
    expect(existsSync('scripts/download-task-attachment.ts')).toBe(true)
    expect(readFileSync(WORKFLOW, 'utf8')).toContain('Bash(npx tsx scripts/*)')
  })

  it('saves the pictures in a git-ignored folder', () => {
    expect(folder).not.toBe('')
    // Exits 1, and so throws, when the path is not ignored.
    expect(() => execFileSync('git', ['check-ignore', '-q', `${folder}/id/shot.png`])).not.toThrow()
  })

  it('saves them where no step uploads or caches them', () => {
    const stored = storedPaths()
    expect(stored).toContain('.agent-output/')
    const target = `${folder}/id/shot.png`
    const covering = stored.filter(path => {
      const root = posix.normalize(path.replace('${{ github.workspace }}', '.')).replace(/\/$/, '')
      return root === '.' || posix.matchesGlob(target, root) || posix.matchesGlob(target, `${root}/**`)
    })
    expect(covering).toEqual([])
  })
})
