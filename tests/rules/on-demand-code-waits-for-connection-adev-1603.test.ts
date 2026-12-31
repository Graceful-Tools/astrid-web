/**
 * RULE — ADEV-1603: a component loaded on demand waits for the connection.
 *
 * React keeps a failed next/dynamic or React.lazy import for good and throws it at the page's
 * error screen. One such component without the wait is enough for the whole app to turn into
 * "Something went wrong" when the connection drops before its code has arrived, with nobody
 * touching anything. `loadWhenOnline` (lib/load-when-online.ts) keeps it pending instead.
 *
 * Pending needs somewhere to wait: next/dynamic with neither `loading` nor `ssr: false` adds no
 * Suspense boundary of its own, so it would hide whatever is around it until the reconnect.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'

const ROOTS = ['app', 'components', 'contexts', 'hooks', 'lib']

function sourceFiles(): string[] {
  return ROOTS.flatMap(root => (readdirSync(join(process.cwd(), root), { recursive: true }) as string[])
    .filter(file => /\.tsx?$/.test(file))
    .map(file => join(root, file)))
}

/** What each on-demand component in `source` gets wrong, one line each. */
function problems(source: string, file = 'example.tsx'): { count: number; found: string[] } {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const dynamicNames = new Set<string>()
  const lazyNames = new Set<string>()
  const initializers = new Map<string, ts.Expression>()
  const calls: ts.CallExpression[] = []

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const { name, namedBindings } = node.importClause ?? {}
      if (node.moduleSpecifier.text === 'next/dynamic' && name) dynamicNames.add(name.text)
      if (node.moduleSpecifier.text === 'react' && namedBindings && ts.isNamedImports(namedBindings)) {
        for (const item of namedBindings.elements) {
          if ((item.propertyName ?? item.name).text === 'lazy') lazyNames.add(item.name.text)
        }
      }
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      initializers.set(node.name.text, node.initializer)
    }
    if (ts.isCallExpression(node)) calls.push(node)
    ts.forEachChild(node, visit)
  }
  visit(tree)

  const called = (node: ts.CallExpression) => node.expression.getText(tree)
  /** Follows a loader kept in a const, as `dynamic(loadX)` and `loadX().then(...)` do. */
  const waits = (node: ts.Node, seen = new Set<string>()): boolean => {
    if (ts.isCallExpression(node) && called(node) === 'loadWhenOnline') return true
    if (ts.isIdentifier(node) && initializers.has(node.text) && !seen.has(node.text)) {
      return waits(initializers.get(node.text)!, new Set(seen).add(node.text))
    }
    return ts.forEachChild(node, child => waits(child, seen)) ?? false
  }

  const found: string[] = []
  let count = 0
  for (const call of calls) {
    const isDynamic = dynamicNames.has(called(call))
    if (!isDynamic && !lazyNames.has(called(call)) && called(call) !== 'React.lazy') continue
    count += 1
    const [loader, options] = call.arguments
    const at = `${file}:${tree.getLineAndCharacterOfPosition(call.getStart(tree)).line + 1}`
    if (!waits(loader)) found.push(`${at} loads without loadWhenOnline`)
    if (isDynamic && !/\bloading\b|\bssr:\s*false\b/.test(options?.getText(tree) ?? '')) {
      found.push(`${at} has neither \`loading\` nor \`ssr: false\``)
    }
  }
  return { count, found }
}

describe('ADEV-1603: code loaded on demand waits for the connection', () => {
  it('every next/dynamic and React.lazy component does', () => {
    const results = sourceFiles().map(file => {
      const source = readFileSync(join(process.cwd(), file), 'utf8')
      return /next\/dynamic|\blazy\b/.test(source) ? problems(source, file) : { count: 0, found: [] }
    })
    expect(results.reduce((sum, { count }) => sum + count, 0)).toBeGreaterThan(40)
    expect(results.flatMap(({ found }) => found)).toEqual([])
  })

  it.each([
    ['next/dynamic', `import dynamic from 'next/dynamic'\nconst A = dynamic(() => import('./a'), { ssr: false })`],
    ['next/dynamic under another name', `import later from 'next/dynamic'\nconst A = later(() => import('./a'), { ssr: false })`],
    ['React.lazy', `import React from 'react'\nconst A = React.lazy(() => import('./a'))`],
    ['lazy', `import { lazy } from 'react'\nconst A = lazy(() => import('./a'))`],
    ['a loader kept in a const', `import { lazy } from 'react'\nconst load = () => import('./a')\nconst A = lazy(load)`],
  ])('catches %s without the wait', (_name, source) => {
    expect(problems(source).found).toEqual([expect.stringContaining('loads without loadWhenOnline')])
  })

  it('catches a component that would hide the page around it while it waits', () => {
    const source = `import dynamic from 'next/dynamic'\nconst A = dynamic(() => loadWhenOnline(() => import('./a')))`
    expect(problems(source).found).toEqual([expect.stringContaining('has neither')])
  })

  it('accepts the wait, directly or through a const', () => {
    expect(problems(`import dynamic from 'next/dynamic'
      const load = () => loadWhenOnline(() => import('./a'))
      const A = dynamic(() => load().then(m => m.A), { ssr: false })
      const B = dynamic(() => loadWhenOnline(() => import('./b')), { loading: () => null })`)).toEqual({ count: 2, found: [] })
  })

  // Every page's first load carries the wait, so it must not bring the offline database along.
  it('the wait itself imports nothing heavy', () => {
    const imports = (file: string) => [...readFileSync(join(process.cwd(), file), 'utf8').matchAll(/^import .*from ["'](.+)["']/gm)].map(m => m[1])
    expect(imports('lib/load-when-online.ts')).toEqual(['@/lib/online-status'])
    expect(imports('lib/online-status.ts')).toEqual([])
  })
})
