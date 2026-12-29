// @vitest-environment jsdom
/**
 * ADEV-1471: `useAsyncData` cancels a request it replaces. That is not a network failure, so it
 * must not invalidate the cache the way one does.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiGet, onCacheInvalidation } from '@/lib/api'

describe('apiCall and a cancelled request (ADEV-1471)', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('rejects without invalidating the cache, unlike a network failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      init.signal?.throwIfAborted()
      throw new TypeError('Failed to fetch')
    }))
    const invalidated = vi.fn()
    const stop = onCacheInvalidation(invalidated)

    const request = new AbortController()
    request.abort()
    await expect(apiGet('/api/x', { signal: request.signal })).rejects.toThrow()
    expect(invalidated).not.toHaveBeenCalled()

    await expect(apiGet('/api/x', { signal: new AbortController().signal })).rejects.toThrow('Failed to fetch')
    expect(invalidated).toHaveBeenCalledOnce()
    stop()
  })
})
