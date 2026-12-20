// @vitest-environment node
/**
 * ADEV-952: the header's controls (`surfaceHeader`) and what an empty list says (`emptyState`) are
 * astrid-core's rules (ADEV-945). Web asks them, and keeps lib/surface-header.ts and
 * lib/empty-state-rule.ts only as the fail-safe for a page drawn before the browser door has
 * loaded. The fixtures are packages/astrid-rules/fixtures/{surface-header,empty-state}.json,
 * generated in core: both builds and both fail-safes must answer every case.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as glue from '@/packages/astrid-rules/web/astrid_rules_wasm.js'
import { coreRulesDoor } from '@/lib/core-rules/agent-connections'
import { setSurfaceHeaderCore, surfaceHeaderControls, surfaceHeaderFallback, type SurfaceHeaderInput } from '@/lib/surface-header'
import { emptyStateAnswer, emptyStateFallback, setEmptyStateCore, webKeyForEmptyMessage, type EmptyStateInput } from '@/lib/empty-state-rule'
import en from '@/lib/i18n/locales/en.json'

interface Case {
  name: string
  request: { kind: string } & Record<string, unknown>
  answer: { ok: true; value: unknown }
}

const load = (file: string) =>
  (JSON.parse(readFileSync(join(process.cwd(), 'packages/astrid-rules/fixtures', file), 'utf8')) as { cases: Case[] }).cases

const header = load('surface-header.json')
const empty = load('empty-state.json')

glue.initSync({ module: readFileSync(join(process.cwd(), 'packages/astrid-rules/web/astrid_rules_wasm_bg.wasm')) })

const strip = ({ kind: _kind, ...input }: Case['request']) => input

describe('surfaceHeader (ADEV-952)', () => {
  it('both builds advertise it', () => {
    expect(glue.kinds()).toContain('surfaceHeader')
    expect(coreRulesDoor('surfaceHeader')).not.toBeNull()
  })

  it.each(header.map((c) => [c.name, c] as const))('the browser build answers %s', (_n, c) => {
    expect(JSON.parse(glue.runJson(JSON.stringify(c.request)))).toEqual(c.answer)
  })

  it.each(header.map((c) => [c.name, c] as const))('the Node build answers %s', (_n, c) => {
    expect(JSON.parse(coreRulesDoor('surfaceHeader')!(JSON.stringify(c.request)))).toEqual(c.answer)
  })

  it.each(header.map((c) => [c.name, c] as const))('the fail-safe answers %s', (_n, c) => {
    expect(surfaceHeaderFallback(strip(c.request) as unknown as SurfaceHeaderInput)).toEqual(c.answer.value)
  })

  it('asks the door once it is installed, and the table before', () => {
    const c = header[0]
    const input = strip(c.request) as unknown as SurfaceHeaderInput
    expect(surfaceHeaderControls(input)).toEqual(c.answer.value)
    let asked = 0
    setSurfaceHeaderCore((request) => {
      asked += 1
      return glue.runJson(request)
    })
    expect(surfaceHeaderControls(input)).toEqual(c.answer.value)
    expect(asked).toBe(1)
    setSurfaceHeaderCore(null)
  })

  it('ADEV-952: a system list s funnel opens sort and filters, not settings', () => {
    const controls = surfaceHeaderFallback({ surface: 'systemList' })
    expect(controls.find((control) => control.id === 'funnel')?.opens).toBe('sortAndFilters')
  })

  it('ADEV-1005: a named list has one gear, and no funnel, share or chat toggle (core ADEV-997)', () => {
    const ids = (input: SurfaceHeaderInput) => surfaceHeaderFallback(input).map((control) => control.id)
    expect(ids({ surface: 'list', canManage: true })).toEqual(['title', 'gear'])
    expect(ids({ surface: 'list', canManage: true, view: 'board', hasBoard: true, chatPaneHidden: true }))
      .toEqual(['title', 'viewSwitch', 'gear'])
  })

  it('ADEV-1005: full screen follows the rotator on a wide board; copy follows a featured list title', () => {
    const ids = (input: SurfaceHeaderInput) => surfaceHeaderFallback(input).map((control) => control.id)
    expect(ids({ surface: 'list', canManage: true, view: 'board', hasBoard: true })).toEqual(['title', 'viewSwitch', 'fullScreen', 'gear'])
    expect(ids({ surface: 'list', canManage: true, view: 'board', hasBoard: true, width: 'compact' })).not.toContain('fullScreen')
    expect(ids({ surface: 'list', featured: true, hasBoard: true })).toEqual(['title', 'copy'])
  })
})

describe('emptyState (ADEV-952)', () => {
  it('both builds advertise it', () => {
    expect(glue.kinds()).toContain('emptyState')
  })

  it.each(empty.map((c) => [c.name, c] as const))('the browser build answers %s', (_n, c) => {
    expect(JSON.parse(glue.runJson(JSON.stringify(c.request)))).toEqual(c.answer)
  })

  it.each(empty.map((c) => [c.name, c] as const))('the fail-safe answers %s', (_n, c) => {
    expect(emptyStateFallback(strip(c.request) as unknown as EmptyStateInput)).toEqual(c.answer.value)
  })

  it.each(empty.map((c) => [c.name, c] as const))('the door-backed wrapper answers %s', (_n, c) => {
    setEmptyStateCore((request) => glue.runJson(request))
    try {
      const answer = emptyStateAnswer(strip(c.request) as unknown as EmptyStateInput)
      expect(answer.messageKey).toBe((c.answer.value as { messageKey: string }).messageKey)
    } finally {
      setEmptyStateCore(null)
    }
  })

  it('every key the rule can answer has words in web s locale', () => {
    const lookup = (key: string) => key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], en)
    for (const c of empty) {
      const key = webKeyForEmptyMessage((c.answer.value as { messageKey: string }).messageKey)
      expect(typeof lookup(key), key).toBe('string')
    }
  })
})
