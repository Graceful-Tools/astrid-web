/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1471: `useAsyncData` with a `queryKey` is the one place a late answer is dropped, a replaced
 * request is cancelled, and an answer stays with the list it was asked for. Without a `queryKey` the
 * hook does what it always did.
 */

import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useAsyncData, type AsyncDataOptions } from '@/hooks/useAsyncData'

interface Request {
  signal?: AbortSignal
  resolve: (value: string) => void
  reject: (error: Error) => void
}

/** A fetcher whose answers the test releases, in whatever order it likes. */
function heldFetcher() {
  const requests: Request[] = []
  const fetcher = vi.fn(
    (signal?: AbortSignal) =>
      new Promise<string>((resolve, reject) => {
        requests.push({ signal, resolve, reject })
      })
  )
  return { requests, fetcher }
}

function setup(initial: AsyncDataOptions<string>) {
  const { requests, fetcher } = heldFetcher()
  const hook = renderHook((options: AsyncDataOptions<string>) => useAsyncData(fetcher, options), {
    initialProps: initial,
  })
  return { requests, fetcher, ...hook }
}

describe('useAsyncData with a queryKey (ADEV-1471)', () => {
  it('keeps the newest answer when the answers arrive in reverse order', async () => {
    const onSuccess = vi.fn()
    const { requests, result } = setup({ queryKey: 'keys', onSuccess })
    act(() => void result.current.refetch())
    expect(requests).toHaveLength(2)

    await act(async () => requests[1].resolve('newer'))
    await act(async () => requests[0].resolve('older'))

    expect(result.current.data).toBe('newer')
    expect(onSuccess).toHaveBeenCalledTimes(1)
  })

  it('still loads until the newest request answers, whatever an older one does', async () => {
    const { requests, result } = setup({ queryKey: 'keys' })
    act(() => void result.current.refetch())

    await act(async () => requests[0].reject(new Error('older failed')))

    expect(result.current.isLoading).toBe(true)
    expect(result.current.error).toBeNull()
  })

  it('never shows one list under another while switching quickly', async () => {
    const { requests, result, rerender } = setup({ queryKey: 'list-a' })
    await act(async () => requests[0].resolve('people of a'))
    expect(result.current.data).toBe('people of a')

    rerender({ queryKey: 'list-b' })
    expect(result.current.data).toBeNull()
    expect(result.current.isLoading).toBe(true)
    rerender({ queryKey: 'list-c' })
    expect(result.current.data).toBeNull()

    await act(async () => requests[2].resolve('people of c'))
    await act(async () => requests[1].resolve('people of b'))
    expect(result.current.data).toBe('people of c')
  })

  it('cancels a request that is replaced, by a refetch or by another key', () => {
    const { requests, result, rerender } = setup({ queryKey: 'list-a' })
    act(() => void result.current.refetch())
    expect(requests.map(request => request.signal?.aborted)).toEqual([true, false])

    rerender({ queryKey: 'list-b' })
    expect(requests.map(request => request.signal?.aborted)).toEqual([true, true, false])
  })

  it('cancels on unmount, says nothing afterwards, and starts nothing new', async () => {
    const onSuccess = vi.fn()
    const onError = vi.fn()
    const { requests, result, unmount } = setup({ queryKey: 'keys', onSuccess, onError })
    const { refetch } = result.current
    unmount()
    expect(requests[0].signal?.aborted).toBe(true)

    await act(async () => requests[0].reject(new DOMException('Aborted', 'AbortError')))
    await act(async () => refetch())

    expect(onSuccess).not.toHaveBeenCalled()
    expect(onError).not.toHaveBeenCalled()
    expect(requests).toHaveLength(1)
  })

  it('keeps known data when a refresh fails, and says it failed', async () => {
    const { requests, result } = setup({ queryKey: 'keys' })
    await act(async () => requests[0].resolve('known'))
    act(() => void result.current.refetch())
    expect(result.current.data).toBe('known')
    await act(async () => requests[1].reject(new Error('offline')))

    expect(result.current.data).toBe('known')
    expect(result.current.isError).toBe(true)
    expect(result.current.error?.message).toBe('offline')
  })

  it('stops loading when it is skipped mid-request, and asks again after', async () => {
    const { requests, result, rerender } = setup({ queryKey: 'list-a' })
    rerender({ queryKey: 'list-a', skip: true })
    expect(requests[0].signal?.aborted).toBe(true)
    expect(result.current.isLoading).toBe(false)

    rerender({ queryKey: 'list-a', skip: false })
    await act(async () => requests[1].resolve('people'))
    expect(result.current.data).toBe('people')
  })

  it('setData wins over an answer that was already on its way', async () => {
    const { requests, result } = setup({ queryKey: 'keys' })
    await act(async () => requests[0].resolve('gemini,copilot'))
    act(() => void result.current.refetch())
    act(() => result.current.setData('gemini'))
    await act(async () => requests[1].resolve('gemini,copilot'))

    expect(result.current.data).toBe('gemini')
    expect(result.current.isLoading).toBe(false)
  })

  it('a refetch kept from an earlier render asks for the current key', async () => {
    const { requests, result, rerender } = setup({ queryKey: 'list-a' })
    const { refetch } = result.current
    rerender({ queryKey: 'list-b' })
    act(() => void refetch())
    await act(async () => requests[2].resolve('people of b'))
    expect(result.current.data).toBe('people of b')
  })
})

describe('useAsyncData without a queryKey is unchanged (ADEV-1471)', () => {
  it('passes the fetcher nothing and takes whichever answer comes last', async () => {
    const { requests, fetcher, result } = setup({})
    act(() => void result.current.refetch())
    expect(fetcher.mock.calls).toEqual([[], []])

    await act(async () => requests[1].resolve('newer'))
    await act(async () => requests[0].resolve('older'))
    expect(result.current.data).toBe('older')
  })

  it('keeps the previous data on screen while its deps change', async () => {
    const { requests, result, rerender } = setup({ deps: ['a'] })
    await act(async () => requests[0].resolve('a'))
    rerender({ deps: ['b'] })
    expect(result.current.data).toBe('a')
    expect(result.current.isLoading).toBe(true)
    await act(async () => requests[1].resolve('b'))
    expect(result.current.data).toBe('b')
  })

  it('clears the error as a refetch starts, and drops an answer after unmount', async () => {
    const onSuccess = vi.fn()
    const { requests, result, unmount } = setup({ onSuccess })
    await act(async () => requests[0].reject(new Error('offline')))
    expect(result.current.isError).toBe(true)
    act(() => void result.current.refetch())
    expect(result.current.error).toBeNull()
    unmount()
    await act(async () => requests[1].resolve('late'))
    expect(onSuccess).not.toHaveBeenCalled()
  })
})
