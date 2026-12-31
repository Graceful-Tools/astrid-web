/**
 * ADEV-1601: a panel whose code is not on the device yet, opened offline, took the whole app down to
 * "Something went wrong", and it stayed that way after reconnecting: React.lazy keeps a failed
 * import for good. The panel now waits, and opens by itself once the connection is back.
 */
import React from 'react'
import dynamic from 'next/dynamic'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { loadWhenOnline } from '@/components/TaskManager/load-when-online'

const setOnline = (online: boolean) => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online)
const chunkError = () => new Error('Failed to load chunk')

function open(load: () => Promise<React.ComponentType>) {
  const Panel = dynamic(() => loadWhenOnline(load), { ssr: false, loading: () => <p>Loading</p> })
  render(<Panel />)
}

const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))

describe('ADEV-1601: a panel opened before its code has loaded', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('waits while offline, then opens on reconnect', async () => {
    setOnline(false)
    const load = vi.fn<() => Promise<React.ComponentType>>()
      .mockRejectedValueOnce(chunkError())
      .mockResolvedValue(() => <p>Details</p>)
    open(load)
    await settle(60_000)
    expect(screen.getByText('Loading')).toBeTruthy()
    expect(load).toHaveBeenCalledTimes(1)

    setOnline(true)
    act(() => { window.dispatchEvent(new Event('online')) })
    await settle()
    expect(screen.getByText('Details')).toBeTruthy()
  })

  it('survives a first try after reconnecting that also fails', async () => {
    setOnline(true)
    const load = vi.fn<() => Promise<React.ComponentType>>()
      .mockRejectedValueOnce(chunkError())
      .mockResolvedValue(() => <p>Details</p>)
    open(load)
    await settle(5_000)
    expect(screen.getByText('Details')).toBeTruthy()
  })

  it('gives up when online and the code really is gone', async () => {
    setOnline(true)
    const load = vi.fn<() => Promise<React.ComponentType>>().mockRejectedValue(chunkError())
    const gaveUp = expect(loadWhenOnline(load)).rejects.toThrow('Failed to load chunk')
    await vi.advanceTimersByTimeAsync(60_000)
    await gaveUp
    expect(load).toHaveBeenCalledTimes(3)
  })

  it('every panel in lazy-panels loads this way', () => {
    const source = readFileSync(join(process.cwd(), 'components/TaskManager/lazy-panels.tsx'), 'utf8')
    const panels = source.match(/= dynamic\(/g) ?? []
    const waiting = source.match(/= dynamic\(\s*\(\) => loadWhenOnline\(/g) ?? []
    expect(panels.length).toBeGreaterThan(0)
    expect(waiting).toHaveLength(panels.length)
  })
})
