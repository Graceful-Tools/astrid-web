/**
 * The tabs of a list's settings, and what a project may connect (ADEV-536, ADEV-528).
 *
 * astrid-core decides both: `astrid_rules::rows::list_settings`, the door's `listSettings`,
 * `projectSourceOffering` and `projectSourceConnectFields`, shared with iOS, the Mac, Windows and
 * Android. The browser door installs itself here once it has loaded (lib/core-rules/browser-board.ts,
 * lazy, so this file imports no door and costs the first load nothing, AWTD-1593). The tables below
 * answer until then, on the server and in the first client render alike, and whenever the core
 * cannot answer. tests/lib/core-rules-list-settings-adev-536.test.ts replays core's fixture through
 * both, so they cannot drift.
 *
 * Web asks with `filtersAsTab: false`: Sort & Filters stays in its toolbar popover.
 */
export type ListSettingsTabId = 'members' | 'insights' | 'admin' | 'projectAgents'

export interface ListSettingsInput {
  /** A saved filter is a query, not a place (`TaskList.isVirtual`). */
  isSavedFilter: boolean
  canEditSettings: boolean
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

// No `filters`: web asks without it (Sort & Filters is a toolbar popover), so the core never sends it.
const TAB_IDS: readonly ListSettingsTabId[] = ['members', 'insights', 'admin', 'projectAgents']

/** The fail-safe: what core answers for web, kept here for when it cannot be asked. */
export function listSettingsTabsFallback({ isSavedFilter, canEditSettings }: ListSettingsInput): ListSettingsTabId[] {
  const tabs: ListSettingsTabId[] = ['members']
  if (!isSavedFilter) tabs.push('insights')
  if (canEditSettings) {
    tabs.push('admin')
    if (!isSavedFilter) tabs.push('projectAgents')
  }
  return tabs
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

export function listSettingsTabs(input: ListSettingsInput): ListSettingsTabId[] {
  const key = `tabs:${input.isSavedFilter}:${input.canEditSettings}`
  if (answered.has(key)) return answered.get(key) as ListSettingsTabId[]
  const value = ask({
    kind: 'listSettings',
    listKind: input.isSavedFilter ? 'savedFilter' : 'regular',
    // Web's tabs do not depend on the project: its sections read their own gates.
    inProject: false,
    hasBoard: false,
    canEditSettings: input.canEditSettings,
    filtersAsTab: false,
  }) as { tabs?: { id?: unknown }[] } | undefined
  const ids = Array.isArray(value?.tabs) ? value.tabs.map((tab) => tab.id) : null
  if (!ids || !ids.every((id): id is ListSettingsTabId => TAB_IDS.includes(id as ListSettingsTabId))) {
    return listSettingsTabsFallback(input)
  }
  answered.set(key, ids)
  return ids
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
