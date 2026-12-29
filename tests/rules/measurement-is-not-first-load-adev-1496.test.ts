/**
 * RULE — ADEV-1496: measuring the page does not weigh on the page.
 *
 * Next's `web-vitals` copy (reached through components/web-vitals-reporter.tsx), Vercel
 * Analytics and Speed Insights draw nothing and act only in effects, yet all three sat in the
 * first load of every [locale] page. They now load after hydration through next/dynamic. The
 * vitals observers ask the browser for buffered entries, so starting late loses no sample.
 *
 * Checked as a grep, like layout-background-work-is-not-first-load: one static import line
 * puts the code back, and nothing else would say so until the ceiling is reached again.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (file: string) => readFileSync(join(process.cwd(), file), 'utf8')

/** `import ... from '<module>'` at the top level, not `import('<module>')`. */
const staticallyImports = (source: string, specifier: string) =>
  new RegExp(`^import\\s[^;]*?from\\s+['"]${specifier}`, 'm').test(source)

const FILES = ['app/[locale]/layout.tsx', 'components/providers.tsx', 'components/deferred-vercel-insights.tsx']
const MEASUREMENT = ['@vercel/analytics', '@vercel/speed-insights', '@/components/web-vitals-reporter', 'next/web-vitals']

describe('ADEV-1496: measurement code loads after hydration', () => {
  it.each(FILES)('%s does not statically import it', (file) => {
    const source = read(file)
    expect(MEASUREMENT.filter((specifier) => staticallyImports(source, specifier))).toEqual([])
  })

  it('it is still mounted', () => {
    expect(read('app/[locale]/layout.tsx')).toMatch(/<DeferredVercelInsights \/>/)
    expect(read('components/providers.tsx')).toMatch(/<WebVitalsReporter \/>/)
  })
})
