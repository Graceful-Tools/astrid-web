/**
 * What a list's settings and a project's settings show, and what a project may connect (ADEV-536,
 * ADEV-528, ADEV-1684).
 *
 * astrid-core decides it: `astrid_rules::rows::list_settings`, the door's `listSettings`,
 * `settingsParts`, `projectSourceOffering` and `projectSourceConnectFields`, shared with iOS, the
 * Mac, Windows and Android. The browser door installs itself here once it has loaded
 * (lib/core-rules/browser-board.ts, lazy, so this file imports no door and costs the first load
 * nothing, AWTD-1593). The tables below answer until then, on the server and in the first client
 * render alike, and whenever the core cannot answer.
 * tests/lib/core-rules-list-settings-adev-536.test.ts replays core's fixture through both, so they
 * cannot drift.
 *
 * Web asks with filtersAsTab, as the iPhone, iPad and Mac do: Filters is the first tab (ADEV-1233).
 */
export type ListSettingsTabId = 'filters' | 'members' | 'insights' | 'admin' | 'projectAgents'

/** The title of each tab, in both windows. */
export const SETTINGS_TAB_TITLE_KEYS: Record<ListSettingsTabId, string> = {
  filters: 'listSettings.filtersTab',
  members: 'lists.members',
  insights: 'listInsights.tab',
  admin: 'listSettings.adminTab',
  projectAgents: 'listSettings.agentsTab',
}

export type SettingsFor = 'list' | 'project'

export interface SettingsLayoutInput {
  settingsFor: SettingsFor
  /** A saved filter is a query, not a place (`TaskList.isVirtual`). */
  isSavedFilter?: boolean
  canEditSettings: boolean
  inProject?: boolean
  /** Board columns and rows are edited only where there is a board. */
  hasBoard?: boolean
}

export interface SettingsTab {
  id: ListSettingsTabId
  /** What the tab shows, in order. */
  sections: string[]
}

export interface SettingsPartsInput {
  settingsFor: SettingsFor
  isSavedFilter?: boolean
  canEditSettings: boolean
  canEditTasks: boolean
}

/** One piece of a section: the people of the Members tab, or the agents that are alive. */
export interface SettingsPart {
  section: string
  id: string
}

export interface SourceService {
  key: string
  name: string
}
export type SourceKind = 'metric' | 'experiment' | 'estimator'
export interface SourcesOffering {
  services: Record<SourceKind, SourceService[]>
  customEndpoints: boolean
}
export interface ConnectFields {
  required: string[]
  optional: string[]
}

type RunJson = (request: string) => string

const TAB_IDS: readonly ListSettingsTabId[] = ['filters', 'members', 'insights', 'admin', 'projectAgents']

/** The fail-safe: what core answers for web, kept here for when it cannot be asked. */
export function settingsLayoutFallback(input: SettingsLayoutInput): SettingsTab[] {
  const project = input.settingsFor === 'project'
  const savedFilter = !project && input.isSavedFilter === true
  const inProject = project || input.inProject === true

  const tabs: SettingsTab[] = []
  if (!project) tabs.push({ id: 'filters', sections: ['filters'] })
  tabs.push({ id: 'members', sections: ['members'] })
  if (!project && !savedFilter) tabs.push({ id: 'insights', sections: ['insights'] })
  if (!input.canEditSettings) return tabs

  tabs.push({
    id: 'admin',
    sections: project
      ? ['nameAndDescription', 'appearance', 'projectLists', 'dangerZone']
      : [
          'nameAndDescription',
          'appearance',
          'defaultTaskSettings',
          ...(savedFilter ? [] : ['externalSync']),
          'recentlyCompleted',
          'listId',
          'dangerZone',
        ],
  })
  if (savedFilter) return tabs

  tabs.push({
    id: 'projectAgents',
    sections: [
      'project',
      ...(inProject && input.hasBoard ? ['boardColumns', 'boardRows'] : []),
      'goals',
      ...(inProject ? ['connectedServices', 'ideas'] : []),
      'aiAgent',
      'agentPolicy',
    ],
  })
  return tabs
}

export function settingsPartsFallback(input: SettingsPartsInput): SettingsPart[] {
  const { settingsFor, canEditSettings, canEditTasks } = input
  const savedFilter = settingsFor === 'list' && input.isSavedFilter === true
  const parts: SettingsPart[] = [{ section: 'members', id: 'people' }]
  if (canEditSettings) parts.push({ section: 'members', id: 'sharedAgents' })
  if (canEditTasks && !savedFilter) parts.push({ section: 'members', id: 'ownAgents' })
  if (canEditSettings && settingsFor === 'list') parts.push({ section: 'members', id: 'privacy' })
  if (canEditSettings && !savedFilter) parts.push({ section: 'aiAgent', id: 'agentsAlive' })
  return parts
}

/** The estimator every deployment has. It needs no connector, so it is never offered. */
const BUILTIN_ESTIMATOR = 'builtin'
export const CUSTOM_SERVICE = 'custom'

const listOf = (value: unknown): SourceService[] => (Array.isArray(value) ? value : [])

/** `goalSignals` from `/api/v1/capabilities`; anything missing offers nothing. */
export function sourceOfferingFallback(signals: Record<string, unknown> | null | undefined): SourcesOffering {
  return {
    services: {
      metric: listOf(signals?.metricSources),
      experiment: listOf(signals?.experimentSources),
      estimator: listOf(signals?.estimators).filter((service) => service.key !== BUILTIN_ESTIMATOR),
    },
    customEndpoints: signals?.customEndpoints === true,
  }
}

export function connectFieldsFallback(serviceKey: string): ConnectFields {
  return serviceKey === CUSTOM_SERVICE
    ? { required: ['endpointUrl'], optional: ['credential'] }
    : { required: [], optional: [] }
}

let door: RunJson | null = null
const answered = new Map<string, unknown>()

/** Ask `runJson` (the loaded browser door) from now on; null goes back to the tables. */
export function setListSettingsCore(runJson: RunJson | null): void {
  door = runJson
  answered.clear()
}

function ask(request: Record<string, unknown>): unknown {
  if (!door) return undefined
  try {
    const reply = JSON.parse(door(JSON.stringify(request))) as { ok?: boolean; value?: unknown }
    return reply.ok === true ? reply.value : undefined
  } catch {
    return undefined
  }
}

/** Core's answer, kept so that the same question gives the same array, or the fallback's. */
function answerOr<T>(request: Record<string, unknown>, read: (value: unknown) => T | null, fallback: () => T): T {
  const key = JSON.stringify(request)
  if (answered.has(key)) return answered.get(key) as T
  const value = read(ask(request))
  if (value === null) return fallback()
  answered.set(key, value)
  return value
}

function readTabs(value: unknown): SettingsTab[] | null {
  const tabs = (value as { tabs?: unknown } | undefined)?.tabs
  if (!Array.isArray(tabs)) return null
  if (!tabs.every((tab) => TAB_IDS.includes(tab?.id) && Array.isArray(tab.sections))) return null
  return tabs.map(({ id, sections }) => ({ id, sections: sections.map((section: { id: string }) => section.id) }))
}

const readParts = (value: unknown): SettingsPart[] | null =>
  Array.isArray(value) ? value.map(({ section, id }) => ({ section, id })) : null

const listKind = (isSavedFilter?: boolean) => (isSavedFilter ? 'savedFilter' : 'regular')

/** The tabs of the window, and the sections of each, in order. */
export function settingsLayout(input: SettingsLayoutInput): SettingsTab[] {
  return answerOr(
    {
      kind: 'listSettings',
      settingsFor: input.settingsFor,
      listKind: listKind(input.isSavedFilter),
      inProject: input.inProject === true,
      hasBoard: input.hasBoard === true,
      canEditSettings: input.canEditSettings,
      filtersAsTab: true,
    },
    readTabs,
    () => settingsLayoutFallback(input),
  )
}

/** The pieces inside the sections that depend on what the reader may do, in order. */
export function settingsParts(input: SettingsPartsInput): SettingsPart[] {
  return answerOr(
    {
      kind: 'settingsParts',
      settingsFor: input.settingsFor,
      listKind: listKind(input.isSavedFilter),
      canEditSettings: input.canEditSettings,
      canEditTasks: input.canEditTasks,
    },
    readParts,
    () => settingsPartsFallback(input),
  )
}

export function projectSourceOffering(signals: Record<string, unknown> | null | undefined): SourcesOffering {
  const value = ask({ kind: 'projectSourceOffering', ...(signals ? { signals } : {}) }) as
    | { metric?: unknown; experiment?: unknown; estimator?: unknown; customEndpoints?: unknown }
    | undefined
  if (!value) return sourceOfferingFallback(signals)
  return {
    services: { metric: listOf(value.metric), experiment: listOf(value.experiment), estimator: listOf(value.estimator) },
    customEndpoints: value.customEndpoints === true,
  }
}

export function projectSourceConnectFields(serviceKey: string): ConnectFields {
  const value = ask({ kind: 'projectSourceConnectFields', serviceKey }) as Partial<ConnectFields> | undefined
  return Array.isArray(value?.required) && Array.isArray(value?.optional)
    ? { required: value.required, optional: value.optional }
    : connectFieldsFallback(serviceKey)
}
