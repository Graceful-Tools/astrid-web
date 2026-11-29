import { describe, expect, it, vi } from 'vitest'

const redirects: string[] = []
vi.mock('next/navigation', () => ({
  permanentRedirect: (to: string) => {
    redirects.push(to)
    throw new Error('NEXT_REDIRECT')
  },
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND')
  },
}))

import { enabledConnectionCatalog } from '@/lib/connections/catalog'
import { generateStaticParams } from '@/app/[locale]/docs/connections/[id]/page'
import McpDocsRedirect from '@/app/[locale]/docs/mcp/page'
import LoopsDocsRedirect from '@/app/[locale]/docs/loops/page'
import IntegrateDocsRedirect from '@/app/[locale]/docs/integrate/page'

describe('ADEV-418 docs page per connection', () => {
  it('has a docs page for every enabled catalog entry', () => {
    expect(generateStaticParams().map((p) => p.id)).toEqual(
      enabledConnectionCatalog().map((entry) => entry.id)
    )
  })

  it('redirects the three old guides to pages that exist', () => {
    for (const redirect of [McpDocsRedirect, LoopsDocsRedirect, IntegrateDocsRedirect]) {
      expect(() => redirect()).toThrow('NEXT_REDIRECT')
    }
    const ids = new Set(enabledConnectionCatalog().map((entry) => entry.id))
    for (const to of redirects) {
      expect(to === '/docs' || ids.has(to.replace('/docs/connections/', ''))).toBe(true)
    }
  })
})
