// @vitest-environment node
/**
 * ADEV-536: list settings' tabs and the project-source offering are astrid-core's rules
 * (`rows::list_settings`, the door's `listSettings`, `projectSourceOffering` and
 * `projectSourceConnectFields`). Web asks them, and keeps its tables only as the fail-safe for a
 * page drawn before the browser door has loaded. The fixture is
 * packages/astrid-rules/fixtures/list-settings.json, generated in core; the Node build, the browser
 * build and web's fallback must all answer it.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as glue from '@/packages/astrid-rules/web/astrid_rules_wasm.js'
import { coreRulesDoor } from '@/lib/core-rules/agent-connections'
import {
  connectFieldsFallback,
  projectSourceConnectFields,
  projectSourceOffering,
  setListSettingsCore,
  settingsLayout,
  settingsLayoutFallback,
  settingsParts,
  settingsPartsFallback,
  sourceOfferingFallback,
} from '@/lib/list-settings-layout'

interface Case {
  name: string
  request: Record<string, unknown> & { kind: string }
  answer: { ok: true; value: any }
}

const fixture = JSON.parse(
  readFileSync(join(process.cwd(), 'packages/astrid-rules/fixtures/list-settings.json'), 'utf8'),
) as { cases: Case[] }

glue.initSync({ module: readFileSync(join(process.cwd(), 'packages/astrid-rules/web/astrid_rules_wasm_bg.wasm')) })

const asNamed = <T extends Case>(cases: T[]) => cases.map((c) => [c.name, c] as const)
const ask = (runJson: (r: string) => string, c: Case) => JSON.parse(runJson(JSON.stringify(c.request)))

// Both of web's windows ask this rule, a list's and a project's (ADEV-1684).
const webTabCases = fixture.cases.filter(
  (c) =>
    c.request.kind === 'listSettings' &&
    c.request.filtersAsTab === true &&
    ['regular', 'savedFilter'].includes(c.request.listKind as string),
)
const offeringCases = fixture.cases.filter((c) => c.request.kind === 'projectSourceOffering')
const connectCases = fixture.cases.filter((c) => c.request.kind === 'projectSourceConnectFields')

const partCases = fixture.cases.filter((c) => c.request.kind === 'settingsParts')

const tabsOf = (c: Case) =>
  (c.answer.value.tabs as { id: string; sections: { id: string }[] }[]).map((tab) => ({
    id: tab.id,
    sections: tab.sections.map((section) => section.id),
  }))
const partsOf = (c: Case) =>
  (c.answer.value as { section: string; id: string }[]).map(({ section, id }) => ({ section, id }))
const settingsInput = (c: Case) => ({
  settingsFor: (c.request.settingsFor ?? 'list') as 'list' | 'project',
  isSavedFilter: c.request.listKind === 'savedFilter',
  canEditSettings: c.request.canEditSettings === true,
  canEditTasks: c.request.canEditTasks === true,
  inProject: c.request.inProject === true,
  hasBoard: c.request.hasBoard === true,
})
const tabIds = (input: Partial<Parameters<typeof settingsLayout>[0]>) =>
  settingsLayout({ settingsFor: 'list', canEditSettings: true, ...input }).map((tab) => tab.id)

afterEach(() => setListSettingsCore(null))

describe('both committed builds answer the fixture themselves, with no fallback (ADEV-536)', () => {
  it('the browser build advertises the list-settings rules', () => {
    for (const kind of ['listSettings', 'settingsParts','projectSourceOffering', 'projectSourceConnectFields']) {
      expect(glue.kinds()).toContain(kind)
    }
  })

  it.each(asNamed(fixture.cases))('the Node build answers %s', (_name, c) => {
    const node = coreRulesDoor(c.request.kind)
    expect(node).not.toBeNull()
    expect(ask(node!, c)).toEqual(c.answer)
  })

  it.each(asNamed(fixture.cases))('the browser build answers %s', (_name, c) => {
    expect(ask(glue.runJson, c)).toEqual(c.answer)
  })
})

describe('web draws its tabs and offering from the rule (ADEV-536)', () => {
  it('has web cases to replay', () => {
    expect(webTabCases.length).toBeGreaterThan(0)
    expect(webTabCases.some((c) => c.request.settingsFor === 'project')).toBe(true)
    expect(partCases.length).toBeGreaterThan(0)
    expect(offeringCases.length).toBeGreaterThan(0)
    expect(connectCases.length).toBeGreaterThan(0)
  })

  it.each(asNamed(webTabCases))('the fallback table answers %s', (_name, c) => {
    expect(settingsLayoutFallback(settingsInput(c))).toEqual(tabsOf(c))
  })

  it.each(asNamed(webTabCases))('the door answers %s through the wrapper', (_name, c) => {
    setListSettingsCore(glue.runJson)
    expect(settingsLayout(settingsInput(c))).toEqual(tabsOf(c))
  })

  it.each(asNamed(partCases))('the fallback table answers %s', (_name, c) => {
    expect(settingsPartsFallback(settingsInput(c))).toEqual(partsOf(c))
  })

  it.each(asNamed(partCases))('the door answers %s through the wrapper', (_name, c) => {
    setListSettingsCore(glue.runJson)
    expect(settingsParts(settingsInput(c))).toEqual(partsOf(c))
  })

  it('ADEV-1684: the fallback and the door agree on every question web can ask, not only the fixture\'s', () => {
    setListSettingsCore(glue.runJson)
    for (let bits = 0; bits < 64; bits += 1) {
      const on = (bit: number) => (bits & (1 << bit)) !== 0
      const input = {
        settingsFor: on(0) ? ('project' as const) : ('list' as const),
        isSavedFilter: on(1),
        canEditSettings: on(2),
        canEditTasks: on(3),
        inProject: on(4),
        hasBoard: on(5),
      }
      expect(settingsLayoutFallback(input), JSON.stringify(input)).toEqual(settingsLayout(input))
      expect(settingsPartsFallback(input), JSON.stringify(input)).toEqual(settingsParts(input))
    }
  })

  it('ADEV-1233: the iPad\'s order, Filters first: Filters, Members, Insights, Admin, Project & Agents', () => {
    setListSettingsCore(glue.runJson)
    expect(tabIds({})).toEqual(['filters', 'members', 'insights', 'admin', 'projectAgents'])
    expect(tabIds({ canEditSettings: false })).toEqual(['filters', 'members', 'insights'])
    expect(tabIds({ isSavedFilter: true })).toEqual(['filters', 'members', 'admin'])
  })

  it('falls back when the door cannot answer', () => {
    setListSettingsCore(() => JSON.stringify({ ok: false }))
    expect(tabIds({})).toEqual(['filters', 'members', 'insights', 'admin', 'projectAgents'])
  })

  const toOffering = (value: any) => ({
    services: { metric: value.metric, experiment: value.experiment, estimator: value.estimator },
    customEndpoints: value.customEndpoints,
  })

  it.each(asNamed(offeringCases))('the fallback answers %s', (_name, c) => {
    expect(sourceOfferingFallback(c.request.signals as Record<string, unknown> | undefined)).toEqual(
      toOffering(c.answer.value),
    )
  })

  it.each(asNamed(offeringCases))('the door answers %s through the wrapper', (_name, c) => {
    setListSettingsCore(glue.runJson)
    expect(projectSourceOffering(c.request.signals as Record<string, unknown> | undefined)).toEqual(
      toOffering(c.answer.value),
    )
  })

  it.each(asNamed(connectCases))('the fallback answers %s', (_name, c) => {
    expect(connectFieldsFallback(c.request.serviceKey as string)).toEqual(c.answer.value)
  })

  it.each(asNamed(connectCases))('the door answers %s through the wrapper', (_name, c) => {
    setListSettingsCore(glue.runJson)
    expect(projectSourceConnectFields(c.request.serviceKey as string)).toEqual(c.answer.value)
  })
})
