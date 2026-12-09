/**
 * ADEV-757 — the comment bar's attach menu is astrid-core's `commentAttachMenu` rule (ADEV-755),
 * core-first: packages/astrid-rules/fixtures/comment-attach-menu.json is generated in astrid-core
 * and vendored at the pinned revision. Every case is replayed through the vendored build as the
 * browser door; the cases that match web's own capabilities (no camera, no photo library) are
 * replayed through `commentAttachMenu`, the call the bar makes.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'
import { commentAttachMenu } from '@/lib/comment-attach-menu'

const PACKAGE_DIR = path.join(process.cwd(), 'packages', 'astrid-rules')
const core = loadCoreRulesFrom(PACKAGE_DIR)

interface Case {
  name: string
  request: { kind: string; surface: 'taskComment' | 'listChat'; capabilities?: { camera?: boolean; photoLibrary?: boolean } }
  answer: { ok: true; value: { id: string; labelKey: string }[] }
}
const fixture = JSON.parse(readFileSync(path.join(PACKAGE_DIR, 'fixtures', 'comment-attach-menu.json'), 'utf8')) as { cases: Case[] }

describe('ADEV-757 the core answers every case of comment-attach-menu.json', () => {
  it('reads the fixture, so it cannot pass by matching nothing', () => {
    expect(fixture.cases.length).toBeGreaterThanOrEqual(4)
  })

  for (const c of fixture.cases) {
    it(c.name, () => {
      expect(JSON.parse(core.runJson(JSON.stringify(c.request)))).toEqual(c.answer)
    })
  }
})

describe('ADEV-757 commentAttachMenu, as the bar asks it', () => {
  beforeEach(() => resetBrowserCoreRulesForTests({ runJson: core.runJson, answers: kind => kind === 'commentAttachMenu' }))
  afterEach(() => resetBrowserCoreRulesForTests())

  const web = fixture.cases.filter(c => !c.request.capabilities?.camera && !c.request.capabilities?.photoLibrary)

  it('has a fixture case for each surface web asks for', () => {
    expect([...new Set(web.map(c => c.request.surface))].sort()).toEqual(['listChat', 'taskComment'])
  })

  for (const c of web) {
    it(`${c.name} (web declares no camera and no photo library)`, () => {
      expect(commentAttachMenu(c.request.surface)).toEqual(c.answer.value)
    })
  }

  it('is null before the browser door has loaded', () => {
    resetBrowserCoreRulesForTests(null)
    expect(commentAttachMenu('taskComment')).toBeNull()
  })

  it('is null when the build predates the rule', () => {
    resetBrowserCoreRulesForTests({ runJson: core.runJson, answers: () => false })
    expect(commentAttachMenu('taskComment')).toBeNull()
  })

  it('is null when core answers with an error', () => {
    resetBrowserCoreRulesForTests({
      runJson: () => JSON.stringify({ ok: false, error: { code: 'x', kind: 'x', message: 'x' } }),
      answers: () => true,
    })
    expect(commentAttachMenu('taskComment')).toBeNull()
  })
})
