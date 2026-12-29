/**
 * ADEV-1464: opening a list link while signed out lost the list after signing in.
 *
 * The list pages sent the visitor to a bare /auth/signin and kept the address in sessionStorage,
 * which nothing read back. Every page that needs an account now hands sign-in its own address.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, waitFor } from '@testing-library/react'
import React from 'react'

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }))

vi.mock('next/navigation', () => ({
  useParams: () => ({ listId: 'list-1', id: 'list-1', page: 'agents' }),
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => router,
  usePathname: () => window.location.pathname,
}))
vi.mock('next-auth/react', () => ({
  useSession: () => ({ data: null, status: 'unauthenticated' }),
}))
vi.mock('@/components/TaskManager', () => ({ TaskManager: () => null }))
vi.mock('@/hooks/useBrowserCoreRules', () => ({ useListPermissionsState: () => 'ready' }))
vi.mock('@/lib/offline-db', () => ({ offlineDB: { clearOnPageLoad: vi.fn().mockResolvedValue(undefined) } }))

import ListsPage from '@/app/[locale]/lists/[listId]/page'
import ListPage from '@/app/[locale]/list/[id]/page'
import HomePage from '@/app/[locale]/page'
import FullPageSettings from '@/app/[locale]/settings/fullpage/[page]/page'
import { authConfig } from '@/lib/auth-config'

/** Where the page sent the visitor, whether it replaced or pushed. */
async function signInTarget(): Promise<URL> {
  await waitFor(() => expect(router.replace.mock.calls.length + router.push.mock.calls.length).toBeGreaterThan(0))
  const [href] = [...router.replace.mock.calls, ...router.push.mock.calls][0]
  return new URL(href, window.location.origin)
}

beforeEach(() => {
  router.replace.mockClear()
  router.push.mockClear()
  sessionStorage.clear()
})
afterEach(() => window.history.replaceState(null, '', '/'))

describe('signed out, a page hands sign-in its own address (ADEV-1464)', () => {
  it.each([
    ['/lists/list-1?task=task-1&view=board', ListsPage],
    ['/es/lists/list-1', ListsPage],
    ['/list/list-1?task=task-1&view=board', ListPage],
    ['/?task=task-1', HomePage],
    ['/settings/fullpage/agents?tab=keys', FullPageSettings],
  ])('%s', async (address, Page) => {
    window.history.replaceState(null, '', address)
    render(<Page />)
    const target = await signInTarget()
    expect(target.pathname).toBe('/auth/signin')
    expect(target.searchParams.get('callbackUrl')).toBe(address)
    expect(sessionStorage.getItem('returnTo')).toBeNull()
  })

  it('the home page has no address worth keeping', async () => {
    render(<HomePage />)
    const target = await signInTarget()
    expect(target.pathname + target.search).toBe('/auth/signin')
  })
})

describe('the sign-in redirect rule (ADEV-1464)', () => {
  const baseUrl = 'http://localhost:3000'
  const redirect = (url: string) => authConfig.callbacks!.redirect!({ url, baseUrl })

  it('returns to the list, query included', async () => {
    expect(await redirect('/lists/list-1?task=task-1')).toBe(`${baseUrl}/lists/list-1?task=task-1`)
  })

  it('goes home, with no leftover marker, rather than to a provider callback', async () => {
    expect(await redirect(`${baseUrl}/api/auth/callback/google`)).toBe(baseUrl)
  })

  it('refuses another site', async () => {
    expect(await redirect('http://localhost:3000.evil.test/lists/list-1')).toBe(baseUrl)
  })
})
