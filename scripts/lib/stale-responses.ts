/**
 * Finds code that drops a late answer by hand (ADEV-1475). `useAsyncData` with a
 * `queryKey` does that (ADEV-1471), so `check:pattern-homes` holds it as the one place.
 *
 * Four shapes, all in files that import React:
 *  - flag:        an effect's own boolean, flipped by its cleanup and read in a callback;
 *  - mounted-ref: a ref the cleanup sets to a boolean, read once an answer is back;
 *  - latest-ref:  a ref compared with a captured value once an answer is back
 *                 (a request counter, a latest-key ref);
 *  - abort:       an AbortController aborted by the cleanup or by the next request.
 *
 * It reads the syntax tree, because the names vary (`cancelled`, `active`, `live`) and a
 * flag means nothing without the cleanup and the request around it. It is a guard against
 * the usual shapes, not a proof: a guard split across files is not seen.
 */
import ts from 'typescript'

import type { SourceFile } from './pattern-homes'

export type GuardKind = 'flag' | 'mounted-ref' | 'latest-ref' | 'abort'

export interface StaleGuard {
  kind: GuardKind
  line: number
}

export interface StaleResponseRegister {
  description: string
  /** The one file that may handle a late answer. */
  home: string
  /** Places older than the rule, or that the hook does not fit. Counts only go down. */
  allowed: Array<{ path: string; count: number; reason: string }>
}

const IMPORTS_REACT = /\bfrom\s*["']react["']/
const WORTH_PARSING = /\bAbortController\b|\buse(?:Layout)?Effect\b|\.current\b/
const PROMISE_METHODS = new Set(['then', 'catch', 'finally'])

type Fn = ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.MethodDeclaration

const isFn = (node: ts.Node): node is Fn =>
  ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node)
  ts.forEachChild(node, child => walk(child, visit))
}

/** Every node of a function's own body, not of the functions inside it. */
function walkOwn(fn: Fn, visit: (node: ts.Node) => void): void {
  const step = (node: ts.Node) => {
    visit(node)
    if (!isFn(node)) ts.forEachChild(node, step)
  }
  if (fn.body) step(fn.body)
}

function calledName(call: ts.CallExpression): string | null {
  if (ts.isIdentifier(call.expression)) return call.expression.text
  return ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : null
}

const isPromiseCall = (node: ts.Node): node is ts.CallExpression =>
  ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && PROMISE_METHODS.has(node.expression.name.text)

const waitsForAnswer = (node: ts.Node): boolean => {
  let waits = false
  walk(node, n => { if (ts.isAwaitExpression(n) || isPromiseCall(n)) waits = true })
  return waits
}

/** `x` in `x.current`, or null. */
function refName(node: ts.Node): string | null {
  return ts.isPropertyAccessExpression(node) && node.name.text === 'current' && ts.isIdentifier(node.expression)
    ? node.expression.text
    : null
}

const isBoolean = (node: ts.Node) => node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword

/** The functions an effect returns: written in place, or a `const stop = () => …` in its body. */
function cleanups(effect: Fn): Fn[] {
  const named = new Map<string, Fn>()
  const returned: ts.Expression[] = []
  if (effect.body && !ts.isBlock(effect.body)) returned.push(effect.body)
  walkOwn(effect, node => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && isFn(node.initializer)) {
      named.set(node.name.text, node.initializer)
    }
    if (ts.isFunctionDeclaration(node) && node.name) named.set(node.name.text, node)
    if (ts.isReturnStatement(node) && node.expression) returned.push(node.expression)
  })
  const found = new Set<Fn>()
  const add = (expression: ts.Node) => {
    if (ts.isParenthesizedExpression(expression)) add(expression.expression)
    else if (ts.isConditionalExpression(expression)) [expression.whenTrue, expression.whenFalse].forEach(add)
    else if (isFn(expression)) found.add(expression)
    else if (ts.isIdentifier(expression)) {
      const fn = named.get(expression.text)
      if (fn) found.add(fn)
    }
  }
  returned.forEach(add)
  return [...found]
}

/** The function in which `node` runs after an answer came back: past an `await`, or in a `.then`. */
function afterAnswerIn(node: ts.Node): ts.Node | null {
  for (let at: ts.Node | undefined = node.parent; at; at = at.parent) {
    if (!isFn(at)) continue
    if (ts.isCallExpression(at.parent) && isPromiseCall(at.parent) && at.parent.arguments.some(argument => argument === at)) return at
    let awaited = false
    walkOwn(at, n => { if (ts.isAwaitExpression(n) && n.end <= node.getStart()) awaited = true })
    if (awaited) return at
  }
  return null
}

export function staleResponseGuards(file: SourceFile): StaleGuard[] {
  if (!IMPORTS_REACT.test(file.source) || !WORTH_PARSING.test(file.source)) return []
  const kind = file.path.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const tree = ts.createSourceFile(file.path, file.source, ts.ScriptTarget.Latest, true, kind)
  const found = new Map<string, StaleGuard & { at: number }>()
  const add = (guard: GuardKind, key: string | number, node: ts.Node) => {
    const at = node.getStart()
    const id = `${guard}:${key}`
    if (!found.has(id)) found.set(id, { kind: guard, at, line: tree.getLineAndCharacterOfPosition(at).line + 1 })
  }
  /** Refs some cleanup sets to true or false. */
  const flippedRefs = new Set<string>()

  walk(tree, node => {
    if (!ts.isCallExpression(node) || !/^use(Layout)?Effect$/.test(calledName(node) ?? '')) return
    const effect = node.arguments[0]
    if (!effect || !isFn(effect)) return
    const stops = cleanups(effect)
    const flipped = new Set<string>()
    let aborts = false
    for (const stop of stops) {
      walk(stop, n => {
        if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && isBoolean(n.right)) {
          if (ts.isIdentifier(n.left)) flipped.add(n.left.text)
          const ref = refName(n.left)
          if (ref) flippedRefs.add(ref)
        }
        if (ts.isCallExpression(n) && calledName(n) === 'abort') aborts = true
      })
    }
    if (stops.length === 0 || !waitsForAnswer(effect)) return
    walkOwn(effect, n => {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && isBoolean(n.initializer) && flipped.has(n.name.text)) {
        add('flag', n.pos, n)
      }
      if (aborts && ts.isNewExpression(n) && n.expression.getText() === 'AbortController') add('abort', n.pos, n)
    })
  })

  walk(tree, node => {
    if (ts.isBinaryExpression(node)) {
      const equality = [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(node.operatorToken.kind)
      const ref = refName(node.left) ?? refName(node.right)
      const other = refName(node.left) ? node.right : node.left
      if (equality && ref && ts.isIdentifier(other) && other.text !== 'undefined') {
        const fn = afterAnswerIn(node)
        // One guard per ref and request, however often the request asks.
        if (fn) add('latest-ref', `${ref}:${outermostWait(fn).pos}`, node)
      }
    }
    const ref = refName(node)
    if (ref && flippedRefs.has(ref) && !isAssigned(node) && afterAnswerIn(node)) add('mounted-ref', ref, node)
    if (ts.isNewExpression(node) && node.expression.getText() === 'AbortController' && replacesARequest(node)) add('abort', node.pos, node)
  })
  return [...found.values()].sort((a, b) => a.at - b.at).map(({ kind: guard, line }) => ({ kind: guard, line }))
}

const isAssigned = (node: ts.Node) =>
  ts.isBinaryExpression(node.parent) && node.parent.left === node && node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken

/** A `.then(…).catch(…)` chain is one request: its callbacks share the outermost call. */
function outermostWait(fn: ts.Node): ts.Node {
  let call = fn.parent
  if (!isPromiseCall(call)) return fn
  while (ts.isPropertyAccessExpression(call.parent) && isPromiseCall(call.parent.parent)) call = call.parent.parent
  return call
}

/** The function that makes this controller aborted the one before it. */
function replacesARequest(node: ts.Node): boolean {
  let fn: ts.Node | undefined = node.parent
  while (fn && !isFn(fn)) fn = fn.parent
  if (!fn) return false
  let replaces = false
  walkOwn(fn as Fn, n => {
    if (ts.isCallExpression(n) && calledName(n) === 'abort' && n.end <= node.getStart()) replaces = true
  })
  return replaces
}

const REGISTER = '"staleResponses" in tests/rules/pattern-homes.json'

/** Every problem, as a message a person can act on. Empty means green. */
export function checkStaleResponses(register: StaleResponseRegister, files: SourceFile[]): string[] {
  const problems: string[] = []
  const allowed = new Map<string, number>()
  for (const { path, count, reason } of register.allowed) {
    if (allowed.has(path)) problems.push(`[stale-responses] ${path} is listed twice in ${REGISTER}.`)
    if (!reason.trim()) problems.push(`[stale-responses] ${path} needs a reason in ${REGISTER}.`)
    allowed.set(path, count)
  }
  for (const file of files) {
    if (file.path === register.home) continue
    const guards = staleResponseGuards(file)
    const count = allowed.get(file.path) ?? 0
    allowed.delete(file.path)
    if (guards.length > count) {
      const where = guards.map(guard => `${file.path}:${guard.line} (${guard.kind})`).join(', ')
      problems.push(
        `[stale-responses] ${where}: ${guards.length} hand-written guard(s) against a late answer, ${count} allowed. Read the data with useAsyncData and a queryKey (${register.home}), which drops late answers and cancels replaced requests.`,
      )
    } else if (guards.length < count) {
      problems.push(
        `[stale-responses] ${file.path} has ${guards.length} guard(s), ${count} allowed. ${guards.length ? `Lower its "count" to ${guards.length}` : 'Remove it'} in ${REGISTER}: it only goes down.`,
      )
    }
  }
  for (const [path, count] of allowed) {
    if (count > 0) problems.push(`[stale-responses] ${path} is gone. Remove it from ${REGISTER}.`)
  }
  return problems
}
