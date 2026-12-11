import { existsSync, readFileSync } from 'node:fs'
import { globSync } from 'glob'
// AWTD-1397: Babel's parser, not TypeScript's compiler API, which TypeScript 7 no longer exports.
import { parse } from '@babel/parser'
import { V1_ROUTE_FAMILY_COVERAGE } from '../tests/fixtures/v1-route-coverage'
import { toPosixPath } from './lib/posix-path'

const riskDomains = {
  auth: ['lib/api-auth-wrapper.ts', 'tests/lib/api-auth-wrapper.test.ts'],
  permissions: ['lib/list-permissions.ts', 'tests/lib/list-permissions.test.ts'],
  routes: ['tests/api/legacy-v1-risk-parity.test.ts', 'tests/api/v1-contract.test.ts'],
  offline: ['lib/offline-sync.ts', 'tests/lib/offline-sync.test.ts'],
  sse: ['lib/sse-manager.ts', 'tests/lib/sse-manager.test.ts'],
  files: ['lib/upload-validation.ts', 'tests/lib/upload-validation.test.ts'],
  invitations: ['lib/list-invite.ts', 'tests/lib/list-invite.test.ts'],
  agents: ['lib/ai/prompt-trust.ts', 'tests/lib/assistant-prompt-trust.test.ts'],
} as const

const missing = Object.entries(riskDomains).flatMap(([domain, files]) =>
  files.filter((file) => !existsSync(file)).map((file) => `${domain}: ${file}`)
)
if (missing.length > 0) {
  throw new Error(`Risk coverage manifest references missing files:\n${missing.join('\n')}`)
}

// RISK_CONTROLS_EXTRA_TEST_DIR: a folder of test files to scan as well. Its own test writes its
// fixtures there (outside tests/), so it never adds or deletes files under a tree that other
// suites walk in parallel (AWTD-1397, ADEV-311).
const extraDir = process.env.RISK_CONTROLS_EXTRA_TEST_DIR
const testFiles = [
  ...globSync(['tests/**/*.{test,spec}.{ts,tsx}', 'e2e/**/*.spec.ts'], { nodir: true }).map((file) => toPosixPath(file)),
  ...(extraDir ? globSync('*.{test,spec}.{ts,tsx}', { nodir: true, cwd: extraDir, absolute: true }) : []),
]
type Node = { type: string; start?: number | null; loc?: { start: { line: number } } | null } & Record<string, unknown>

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string'

const isStringLike = (node: Node | undefined) =>
  node?.type === 'StringLiteral' || node?.type === 'TemplateLiteral'

/** `test`, `test.describe`, `it.concurrent`: the dotted name of a callee, or null for anything else. */
const dottedName = (node: Node): string | null => {
  if (node.type === 'Identifier') return node.name as string
  if (node.type === 'MemberExpression' && !node.computed) {
    const object = dottedName(node.object as Node)
    const property = node.property as Node
    return object && property.type === 'Identifier' ? `${object}.${property.name as string}` : null
  }
  return null
}

const indefiniteSkips = testFiles.flatMap((file) => {
  const sourceText = readFileSync(file, 'utf8')
  const ast = parse(sourceText, {
    sourceType: 'module',
    errorRecovery: true,
    plugins: [['typescript', { dts: false }], ...(file.endsWith('.tsx') ? (['jsx'] as const) : [])],
  })
  const lines = sourceText.split('\n')
  const violations: string[] = []

  const visit = (node: Node) => {
    if (node.type === 'CallExpression' && isNode(node.callee) && node.callee.type === 'MemberExpression' && !node.callee.computed) {
      const callee = node.callee
      const property = callee.property as Node
      const method = property.type === 'Identifier' ? (property.name as string) : ''
      const receiver = dottedName(callee.object as Node) ?? ''
      const isDisabledTest = ['skip', 'fixme', 'todo'].includes(method)
      const isTestReceiver = /(?:^|\.)(?:test|it|describe)$/.test(receiver) ||
        /^(?:test|it|describe)\./.test(receiver)

      if (isDisabledTest && isTestReceiver) {
        const condition = (node.arguments as Node[])[0]
        const conditionalSkip =
          method !== 'todo' &&
          receiver !== 'describe' &&
          receiver !== 'test.describe' &&
          condition !== undefined &&
          !(condition.type === 'BooleanLiteral' && condition.value === true) &&
          // vitest it.skip('title', fn): a string first argument is a title, not a condition
          !isStringLike(condition)

        // A todo is a tracked follow-up only when its title names the task that owns it.
        const trackedTodo =
          method === 'todo' &&
          condition?.type === 'StringLiteral' &&
          /\b[A-Z]{2,}-\d+\b/.test(condition.value as string)

        if (!conditionalSkip && !trackedTodo) {
          const line = node.loc?.start.line ?? 1
          const text = sourceText.slice(node.start ?? 0).split('\n')[0] || lines[line - 1]
          violations.push(`${file}:${line}: ${text}`)
        }
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'loc' || key === 'leadingComments' || key === 'trailingComments' || key === 'innerComments') continue
      if (Array.isArray(value)) value.forEach((child) => isNode(child) && visit(child))
      else if (isNode(value)) visit(value)
    }
  }
  visit(ast.program as unknown as Node)
  return violations
})
if (indefiniteSkips.length > 0) {
  throw new Error(
    `Indefinite test skips are not allowed; assert the condition or create a dated task:\n${indefiniteSkips.join('\n')}`
  )
}

// Posix, so `split('/')` below finds the family on Windows too (ADEV-810).
const v1Routes = globSync('app/api/v1/**/route.ts', { nodir: true }).map((file) => toPosixPath(file))
const v1Tests = globSync('tests/api/v1-*.test.ts', { nodir: true }).map((file) => toPosixPath(file))
if (v1Routes.length === 0 || v1Tests.length === 0) {
  throw new Error('The v1 route/test census is unexpectedly empty')
}

const routeFamilies = new Set(
  v1Routes.map((route) => route.slice('app/api/v1/'.length).split('/')[0])
)
const triagedFamilies = new Set(Object.keys(V1_ROUTE_FAMILY_COVERAGE))
const untriagedFamilies = [...routeFamilies].filter((family) => !triagedFamilies.has(family))
const staleFamilies = [...triagedFamilies].filter((family) => !routeFamilies.has(family))
const missingCoverageTests = Object.entries(V1_ROUTE_FAMILY_COVERAGE).flatMap(
  ([family, coverage]) =>
    coverage.tests
      .filter((file) => !existsSync(file))
      .map((file) => `${family}: ${file}`)
)
if (untriagedFamilies.length || staleFamilies.length || missingCoverageTests.length) {
  throw new Error([
    untriagedFamilies.length ? `Untriaged v1 route families: ${untriagedFamilies.join(', ')}` : '',
    staleFamilies.length ? `Stale v1 route families: ${staleFamilies.join(', ')}` : '',
    missingCoverageTests.length
      ? `Missing v1 coverage tests:\n${missingCoverageTests.join('\n')}`
      : '',
  ].filter(Boolean).join('\n'))
}

console.log(
  `Risk controls: ${Object.keys(riskDomains).length} domains, ${v1Routes.length} v1 routes across ${routeFamilies.size} triaged families, ${v1Tests.length} direct v1 test files, no indefinite skips`
)
