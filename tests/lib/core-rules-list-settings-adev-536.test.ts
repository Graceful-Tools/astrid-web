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
  listSettingsTabs,
  listSettingsTabsFallback,
  projectSourceConnectFields,
  projectSourceOffering,
  setListSettingsCore,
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

// Web asks for a list's tabs only. Both builds still replay core's `settingsFor: 'project'` cases
// (ADEV-1686) above; project settings on web does not ask this rule yet.
const webTabCases = fixture.cases.filter(
  (c) =>
    c.request.kind === 'listSettings' &&
    c.request.settingsFor !== 'project' &&
    c.request.filtersAsTab === true &&
    ['regular', 'savedFilter'].includes(c.request.listKind as string),
)
const offeringCases = fixture.cases.filter((c) => c.request.kind === 'projectSourceOffering')
const connectCases = fixture.cases.filter((c) => c.request.kind === 'projectSourceConnectFields')

const tabIds = (c: Case) => (c.answer.value.tabs as { id: string }[]).map((tab) => tab.id)
const settingsInput = (c: Case) => ({
  isSavedFilter: c.request.listKind === 'savedFilter',
  canEditSettings: c.request.canEditSettings === true,
})

afterEach(() => setListSettingsCore(null))

describe('both committed builds answer the fixture themselves, with no fallback (ADEV-536)', () => {
  it('the browser build advertises the list-settings rules', () => {
    for (const kind of ['listSettings', 'projectSourceOffering', 'projectSourceConnectFields']) {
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
    expect(offeringCases.length).toBeGreaterThan(0)
    expect(connectCases.length).toBeGreaterThan(0)
  })

  it.each(asNamed(webTabCases))('the fallback table answers %s', (_name, c) => {
    // The fixture varies inProject and hasBoard; web's tabs do not depend on them.
    expect(listSettingsTabsFallback(settingsInput(c))).toEqual(tabIds(c))
  })

  it.each(asNamed(webTabCases))('the door answers %s through the wrapper', (_name, c) => {
    setListSettingsCore(glue.runJson)
    expect(listSettingsTabs(settingsInput(c))).toEqual(tabIds(c))
  })

  it('ADEV-1233: the iPad\'s order, Filters first: Filters, Members, Insights, Admin, Project & Agents', () => {
    setListSettingsCore(glue.runJson)
    expect(listSettingsTabs({ isSavedFilter: false, canEditSettings: true })).toEqual([
      'filters',
      'members',
      'insights',
      'admin',
      'projectAgents',
    ])
    expect(listSettingsTabs({ isSavedFilter: false, canEditSettings: false })).toEqual(['filters', 'members', 'insights'])
    expect(listSettingsTabs({ isSavedFilter: true, canEditSettings: true })).toEqual(['filters', 'members', 'admin'])
  })

  it('falls back when the door cannot answer', () => {
    setListSettingsCore(() => JSON.stringify({ ok: false }))
    expect(listSettingsTabs({ isSavedFilter: false, canEditSettings: true })).toEqual(
      listSettingsTabsFallback({ isSavedFilter: false, canEditSettings: true }),
    )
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
