/**
 * ADEV-950 — the add-task composer takes its answer from astrid-core's `composer` rule (ADEV-943),
 * core-first: packages/astrid-rules/fixtures/composer.json is generated in astrid-core and vendored
 * at the pinned revision, so web and iOS are held to the same answers. Every case is replayed
 * through the vendored build as the browser door, then through `askComposer`, the call the
 * composer makes (which has to hand core a web list the way core reads it).
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import * as composer from '@/lib/core-rules/composer-adapter'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'
import { askComposer, askNewTaskDefaults, type CoreComposer } from '@/lib/composer-core'
import { buildTaskList } from '../fixtures/domain'

const PACKAGE_DIR = path.join(process.cwd(), 'packages', 'astrid-rules')
const core = loadCoreRulesFrom(PACKAGE_DIR)

interface Case {
  name: string
  request: {
    kind: string
    surface: 'list' | 'boardColumn' | 'project' | 'projectBoardColumn' | 'share' | 'globalEntry'
    list?: Record<string, unknown>
    lists?: Record<string, unknown>[]
    projects?: composer.ComposerProject[]
    statusRole?: string
    viewer?: { userId?: string }
    widthClass?: 'compact' | 'regular' | 'wide'
  }
  answer: { ok: true; value: CoreComposer }
}
const fixture = JSON.parse(readFileSync(path.join(PACKAGE_DIR, 'fixtures', 'composer.json'), 'utf8')) as { cases: Case[] }

describe('ADEV-950 the core answers every case of composer.json', () => {
  it('reads the fixture, so it cannot pass by matching nothing', () => {
    expect(fixture.cases.length).toBeGreaterThanOrEqual(10)
  })

  it('covers every surface the web draws', () => {
    const surfaces = new Set(fixture.cases.map(c => c.request.surface))
    for (const surface of ['list', 'boardColumn', 'project', 'projectBoardColumn']) expect(surfaces).toContain(surface)
  })

  for (const c of fixture.cases) {
    it(c.name, () => {
      expect(JSON.parse(core.runJson(JSON.stringify(c.request)))).toEqual(c.answer)
    })
  }
})

describe('ADEV-950 askComposer, as the composer asks it', () => {
  beforeEach(() => resetBrowserCoreRulesForTests({ runJson: core.runJson, answers: kind => kind === 'composer' || kind === 'quickAddDefaults' }, { composer }))
  afterEach(() => resetBrowserCoreRulesForTests())

  // The web surfaces: a list the way web holds it is what core reads from the fixture's own.
  const web = fixture.cases.filter(c => ['list', 'boardColumn', 'project', 'projectBoardColumn'].includes(c.request.surface))

  for (const c of web) {
    it(`${c.name} (through the adapter)`, () => {
      const answer = askComposer({
        surface: c.request.surface as 'list',
        list: c.request.list as never,
        lists: c.request.lists as never,
        projects: c.request.projects,
        statusRole: c.request.statusRole,
        userId: c.request.viewer?.userId,
        widthClass: c.request.widthClass ?? 'regular',
      })
      expect(answer).toEqual(c.answer.value)
    })
  }

  it('is null before the browser door has loaded', () => {
    resetBrowserCoreRulesForTests(null)
    expect(askComposer({ surface: 'list', userId: 'me', widthClass: 'regular' })).toBeNull()
  })

  it('is null when the build predates the rule', () => {
    resetBrowserCoreRulesForTests({ runJson: core.runJson, answers: () => false }, { composer })
    expect(askComposer({ surface: 'list', userId: 'me', widthClass: 'regular' })).toBeNull()
  })

  it('refuses a viewer who may not add, and offers the copy on a public list', () => {
    const publicList = buildTaskList({ id: 'p', name: 'Public', ownerId: 'someone', privacy: 'PUBLIC' })
    const answer = askComposer({ surface: 'list', list: publicList, userId: 'me', widthClass: 'regular' })
    expect(answer).toMatchObject({ canAdd: false, copyOnly: true })
  })
})

describe('ADEV-950 askNewTaskDefaults, what the bar shows before anything is typed', () => {
  beforeEach(() => resetBrowserCoreRulesForTests({ runJson: core.runJson, answers: kind => kind === 'quickAddDefaults' }, { composer }))
  afterEach(() => resetBrowserCoreRulesForTests())

  it('takes the list default priority and assignee', () => {
    const list = buildTaskList({ id: 'l', name: 'Work', defaultPriority: 3, defaultAssigneeId: 'dana' })
    expect(askNewTaskDefaults(list, 'me')).toEqual({ priority: 3, assigneeId: 'dana' })
  })

  it('starts My Tasks as the viewer', () => {
    expect(askNewTaskDefaults(undefined, 'me')).toEqual({ priority: 0, assigneeId: 'me' })
  })

  it('reads "unassigned" as nobody', () => {
    const list = buildTaskList({ id: 'l', name: 'Work', defaultAssigneeId: 'unassigned' })
    expect(askNewTaskDefaults(list, 'me')?.assigneeId).toBeNull()
  })

  it('is null without the door', () => {
    resetBrowserCoreRulesForTests(null)
    expect(askNewTaskDefaults(undefined, 'me')).toBeNull()
  })
})
