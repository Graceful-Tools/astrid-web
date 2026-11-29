/**
 * One docs page per connection catalog entry (ADEV-418, docs/specs/AGENTS_AND_CONNECTIONS.md §4).
 *
 * The steps and the snippet are the catalog's own, the same ones the in-app flow shows, so a
 * tool added to `lib/connections/catalog.ts` has a page here with no further work. It replaced
 * the separate guides at /docs/mcp, /docs/integrate and /docs/loops, which now redirect.
 */

import Link from 'next/link'
import { notFound } from 'next/navigation'
import { BRAND } from '@/lib/brand/config'
import { connectionEntry, enabledConnectionCatalog } from '@/lib/connections/catalog'
import { scrollShellClassName } from '@/components/scroll-shell'

export function generateStaticParams() {
  return enabledConnectionCatalog().map((entry) => ({ id: entry.id }))
}

export default async function ConnectionDocsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const entry = connectionEntry(id)
  if (!entry || !enabledConnectionCatalog().includes(entry)) notFound()

  const origin = process.env.NEXT_PUBLIC_BASE_URL || `https://${BRAND.domain}`

  return (
    <div className={`${scrollShellClassName} theme-bg-primary`}>
      <main className="mx-auto max-w-2xl space-y-6 p-6">
        <nav className="text-sm">
          <Link href="/docs" className="text-brand hover:underline">
            Docs
          </Link>
        </nav>
        <header className="space-y-2">
          <h1 className="theme-text-primary text-2xl font-semibold">{entry.name}</h1>
          <p className="theme-text-secondary">{entry.description}</p>
        </header>
        <ol className="list-decimal space-y-2 pl-5 theme-text-primary">
          {entry.steps.map((step) => (
            <li key={step.text}>{step.text}</li>
          ))}
        </ol>
        <pre className="theme-bg-secondary theme-border overflow-x-auto rounded-md border p-4 text-sm">
          <code>{entry.snippet({ origin })}</code>
        </pre>
        <p className="text-sm">
          <Link href="/settings/agents-connections" className="text-brand hover:underline">
            Connections
          </Link>
        </p>
      </main>
    </div>
  )
}
