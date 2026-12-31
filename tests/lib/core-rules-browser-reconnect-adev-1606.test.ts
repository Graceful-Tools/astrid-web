// @vitest-environment jsdom
/**
 * ADEV-1606: a page that lost its connection before astrid-core's permission rules had loaded stayed
 * read-only after reconnecting, until Reload. The rules are now asked for again; until they arrive
 * every permission check is still refused.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as glue from '@/packages/astrid-rules/web/astrid_rules_wasm.js'
import {
  browserCoreRules,
  browserListPermissionsState,
  loadBrowserCoreRules,
  resetBrowserCoreRulesForTests,
} from '@/lib/core-rules/browser'
import { canUserManageList } from '@/lib/list-permissions'

glue.initSync({
  module: readFileSync(path.join(process.cwd(), 'packages', 'astrid-rules', 'web', 'astrid_rules_wasm_bg.wasm')),
})

type Load = NonNullable<NonNullable<Parameters<typeof loadBrowserCoreRules>[0]>['load']>
const door = { default: () => Promise.resolve(), runJson: glue.runJson, kinds: glue.kinds }
const lost = () => new Error('Failed to load chunk')
const owner = { id: 'me' }
const list = { id: 'home', name: 'Home', ownerId: 'me', privacy: 'PRIVATE', listMembers: [] }
const mayEdit = () => canUserManageList(owner, list as never)

const setOnline = (online: boolean) => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online)
function reconnect() {
  setOnline(true)
  window.dispatchEvent(new Event('online'))
}
const ready = () => vi.waitFor(() => expect(browserListPermissionsState()).toBe('ready'))

describe('ADEV-1606: the permission rules after a lost connection', () => {
  beforeEach(() => {
    resetBrowserCoreRulesForTests()
    vi.useFakeTimers()
  })
  afterEach(() => {
    resetBrowserCoreRulesForTests()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('refuses everything while offline, then allows editing on reconnect', async () => {
    setOnline(false)
    const load = vi.fn<Load>().mockRejectedValueOnce(lost()).mockResolvedValue(door)
    expect(await loadBrowserCoreRules({ enabled: true, load })).toBeNull()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(load).toHaveBeenCalledTimes(1)
    expect(browserListPermissionsState()).toBe('unavailable')
    expect(mayEdit()).toBe(false)

    reconnect()
    await ready()
    expect(mayEdit()).toBe(true)
    expect(browserCoreRules()?.answers('smartParse')).toBe(true)
  })

  it('survives a first try after reconnecting that also fails', async () => {
    setOnline(false)
    const load = vi.fn<Load>().mockRejectedValueOnce(lost()).mockRejectedValueOnce(lost()).mockResolvedValue(door)
    await loadBrowserCoreRules({ enabled: true, load })
    reconnect()
    await vi.advanceTimersByTimeAsync(0)
    expect(mayEdit()).toBe(false)
    await vi.advanceTimersByTimeAsync(500)
    await ready()
    expect(mayEdit()).toBe(true)
  })

  it('stops asking when online and the code is really gone, and keeps refusing', async () => {
    setOnline(true)
    const load = vi.fn<Load>().mockRejectedValue(lost())
    await loadBrowserCoreRules({ enabled: true, load })
    await vi.advanceTimersByTimeAsync(600_000)
    expect(load).toHaveBeenCalledTimes(3)
    expect(browserListPermissionsState()).toBe('unavailable')
    expect(mayEdit()).toBe(false)
  })

  it('does not ask again when the rules loaded but do not answer permissions', async () => {
    setOnline(true)
    const load = vi.fn<Load>().mockResolvedValue({ ...door, kinds: () => ['smartParse'] })
    await loadBrowserCoreRules({ enabled: true, load })
    reconnect()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(load).toHaveBeenCalledTimes(1)
    expect(browserListPermissionsState()).toBe('unavailable')
  })
})
