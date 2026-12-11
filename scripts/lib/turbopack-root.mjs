/**
 * Where Turbopack's filesystem root is, when `node_modules` is not really here.
 *
 * A `/fixall` worktree shares the main checkout's dependencies by symlink:
 *
 *   www-task-awtd-1240/node_modules -> /Users/jonparis/mycode/astrid-web/node_modules
 *
 * Turbopack rejects that before compiling anything — `Symlink
 * [project]/node_modules is invalid, it points out of the filesystem root` — so
 * predeploy's Build gate could not pass in any worktree whatsoever, while the
 * rest of the gates (vitest, tsc, eslint) follow the symlink happily. The gate
 * was reporting the worktree, not the code (AWTD-1240).
 *
 * `turbopack.root` is the documented answer: Next's own typings call it "the
 * repo root usually", where "only files above this directory can be resolved".
 * Naming an ancestor of both trees satisfies the constraint the symlink breaks.
 *
 * What this must NOT do is hardcode a path, or widen the root for builds that
 * do not need it. So the decision is made from one fact — is `node_modules` a
 * symlink out of the project? — and in a normal checkout, in CI and on Vercel
 * the answer is no and no root is set at all. A production build resolves and
 * traces exactly as it did before.
 *
 * This is `.mjs` rather than TypeScript because `next.config.mjs` imports it,
 * and the config is loaded before anything is compiled — the same reason
 * scripts/lib/build-migration-policy.js is plain JavaScript. Its tests live in
 * tests/scripts/turbopack-root.test.ts.
 */

import { lstatSync, realpathSync } from 'node:fs'
import path, { join } from 'node:path'

/**
 * The path flavour to reason in. The host's by default; tests pass
 * `path.posix` or `path.win32` so each platform's answers are pinned from any
 * machine (ADEV-816, task ff990d64).
 *
 * @typedef {Pick<import('node:path').PlatformPath, 'resolve' | 'parse' | 'sep'>} PathFlavour
 */

/**
 * The deepest directory that contains both paths.
 *
 * Segment-wise, not by string prefix: `/a/bbb` is not inside `/a/bb`, and a
 * `startsWith` check would say it is — which would hand Turbopack a root that
 * does not contain the project.
 *
 * The filesystem root is taken from `parse().root` rather than by splitting on
 * the separator: on Windows the root is `C:\`, and splitting left `C:` — a
 * drive-RELATIVE path — which slipped past the "refuse the root" guard below.
 *
 * @param {string} a
 * @param {string} b
 * @param {PathFlavour} [p]
 * @returns {string | undefined} an absolute path; the bare root (`/`, `C:\`)
 *   when nothing else is shared; `undefined` when the paths are on different
 *   roots (two Windows drives) and so share no directory at all
 */
export function commonAncestor(a, b, p = path) {
  const left = p.resolve(a)
  const right = p.resolve(b)
  const root = p.parse(left).root
  if (p.parse(right).root !== root) return undefined

  const segments = (absolute) => absolute.slice(root.length).split(p.sep).filter(Boolean)
  const l = segments(left)
  const r = segments(right)

  const shared = []
  for (let i = 0; i < Math.min(l.length, r.length); i += 1) {
    if (l[i] !== r[i]) break
    shared.push(l[i])
  }

  return root + shared.join(p.sep)
}

/**
 * Is `candidate` the directory `parent`, or inside it?
 *
 * @param {string} candidate
 * @param {string} parent
 * @param {PathFlavour} p
 */
function isInside(candidate, parent, p) {
  const target = p.resolve(candidate)
  const base = p.resolve(parent)
  return target === base || target.startsWith(base.endsWith(p.sep) ? base : base + p.sep)
}

/**
 * @typedef {{ linked: false } | { linked: true, realPath: string }} NodeModulesFacts
 */

/**
 * What the filesystem says about this project's `node_modules`.
 *
 * A missing `node_modules` reads the same as a real one — "nothing to widen".
 * The build is going to fail either way, and it should fail saying what is
 * actually wrong rather than from a root invented here.
 *
 * @param {string} projectDir
 * @returns {NodeModulesFacts}
 */
export function nodeModulesFacts(projectDir) {
  const nodeModules = join(projectDir, 'node_modules')
  try {
    if (!lstatSync(nodeModules).isSymbolicLink()) return { linked: false }
    return { linked: true, realPath: realpathSync(nodeModules) }
  } catch {
    return { linked: false }
  }
}

/**
 * The value for `turbopack.root`, or `undefined` to leave it unset.
 *
 * @param {string} projectDir the directory holding next.config.mjs
 * @param {NodeModulesFacts} [facts] injected in tests; read from disk otherwise
 * @param {PathFlavour} [p] injected in tests; the host's otherwise
 * @returns {string | undefined}
 */
export function turbopackRoot(projectDir, facts = nodeModulesFacts(projectDir), p = path) {
  if (!facts.linked) return undefined

  // A link that lands inside the project needs no wider root: Turbopack can
  // already see it.
  if (isInside(facts.realPath, projectDir, p)) return undefined

  const root = commonAncestor(projectDir, facts.realPath, p)

  // `/` (or `C:\`) would make the whole filesystem the project's root — slower,
  // and a surprise nobody asked for; two drives share no root at all. Let the
  // build fail with its own message instead.
  if (root === undefined || root === p.parse(root).root) return undefined

  return root
}
