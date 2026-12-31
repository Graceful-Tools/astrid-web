/**
 * RULE — ADEV-1611: the error and 404 pages do not put next/link in every first load.
 *
 * Next loads a segment's error and not-found pages with every route under it. Each of them imported
 * next/link for one "go home" link, so every page downloaded it, twice over (once per boundary),
 * before anything had gone wrong. They link home with a plain <a>: after an error a full page
 * load is also the better way out.
 */

import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render } from '@testing-library/react'

vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
}))

const PAGES = ['app/[locale]/error.tsx', 'app/[locale]/not-found.tsx', 'app/not-found.tsx']

describe('ADEV-1611: error pages stay out of the first load', () => {
  it.each(PAGES)('%s does not import next/link', (file) => {
    expect(readFileSync(join(process.cwd(), file), 'utf8')).not.toMatch(/from\s+['"]next\/link['"]/)
  })

  it('the error page still links home', async () => {
    const { default: ErrorPage } = await import('@/app/[locale]/error')
    const { container } = render(<ErrorPage error={new Error('boom')} reset={() => {}} />)
    expect(container.querySelector('a')?.getAttribute('href')).toBe('/')
  })

  it('the 404 page still links home', async () => {
    const { default: NotFound } = await import('@/app/[locale]/not-found')
    const { container } = render(await NotFound())
    expect(container.querySelector('a')?.getAttribute('href')).toBe('/')
  })
})
