/**
 * The logic behind `npm run check:pattern-homes` (ADEV-949).
 *
 * `check:reuse` is lexical: it cannot see two components doing one job, or a
 * TypeScript file that re-decides a rule astrid-core already answers. Four
 * registers (tests/rules/pattern-homes.json) make the machine hold that:
 *
 *  1. Single-home imports. A UI pattern has one home; only files in that home
 *     may import the pattern's internals. Today's outside importers are a
 *     budget (`allowed`) that only goes down.
 *  2. Core-rule shadows. Files that still decide a core rule in TypeScript are
 *     counted, and the count never rises. A new file whose header names a core
 *     rule must call lib/core-rules/ or it fails.
 *  3. Stale responses (ADEV-1475). A late answer is dropped in hooks/useAsyncData.ts
 *     only. The detection is in ./stale-responses.ts.
 *  4. List and project parity (ADEV-1687). Every settings piece says whether it serves a list, a
 *     project or both. The rule is in ./list-project-parity.ts.
 *
 * Pure functions over `{ path, source }` so the tests can feed fixtures.
 */
import { posix } from "node:path"

import { checkListProjectParity, type ListProjectParityRegister } from "./list-project-parity"
import { checkStaleResponses, type StaleResponseRegister } from "./stale-responses"

export interface SourceFile {
  path: string
  source: string
}

export interface PatternHome {
  id: string
  description: string
  /** Module paths (no extension) that are the pattern's internals. */
  internals: string[]
  /** Files or directories (trailing `/`) that may import the internals. */
  home: string[]
  /** Outside files that import them today. Only ever shrinks. */
  allowed: string[]
  /**
   * Where the pattern is mounted (ADEV-983). Files that import an `entry` module are its
   * surfaces; each must be listed here and named in docs/specs/SHARED_PATTERNS.md.
   */
  mounts?: { entry: string[]; surfaces: string[] }
}

export interface ShadowRegister {
  description: string
  /** Count of `files`. Never rises; lower it when a file stops shadowing. */
  budget: number
  files: string[]
}

export interface PatternHomesRegister {
  version: 1
  patterns: PatternHome[]
  coreRuleShadows: ShadowRegister
  staleResponses: StaleResponseRegister
  listProjectParity: ListProjectParityRegister
}

const IMPORT_SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(["'])([^"'\n]+)\1/g

/** Strip comments so a mention of a module in prose is not an import. */
export function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1")
}

function normalize(specifier: string, fromPath: string): string | null {
  let target: string
  if (specifier.startsWith("@/")) target = specifier.slice(2)
  else if (specifier.startsWith(".")) target = posix.normalize(posix.join(posix.dirname(fromPath), specifier))
  else return null
  return target.replace(/\.(tsx?|jsx?)$/, "").replace(/\/index$/, "")
}

/** Repo-relative module paths a file imports (no extension). */
export function importedModules(file: SourceFile): string[] {
  const out: string[] = []
  for (const match of withoutComments(file.source).matchAll(IMPORT_SPECIFIER)) {
    const target = normalize(match[2], file.path)
    if (target) out.push(target)
  }
  return out
}

function inHome(path: string, home: string[]): boolean {
  return home.some((entry) => (entry.endsWith("/") ? path.startsWith(entry) : path === entry))
}

/** Files outside a pattern's home that import its internals. */
export function outsideImporters(pattern: PatternHome, files: SourceFile[]): string[] {
  const internals = new Set(pattern.internals)
  return files
    .filter((file) => !inHome(file.path, pattern.home) && importedModules(file).some((m) => internals.has(m)))
    .map((file) => file.path)
    .sort()
}

/** Files that mount a pattern (import one of its entry modules), outside the entry modules themselves. */
export function mountingFiles(mounts: NonNullable<PatternHome["mounts"]>, files: SourceFile[]): string[] {
  const entries = new Set(mounts.entry)
  return files
    .filter((file) => !entries.has(file.path.replace(/\.(tsx?|jsx?)$/, "")) && importedModules(file).some((m) => entries.has(m)))
    .map((file) => file.path)
    .sort()
}

/** A header that points at the Rust rule it mirrors; a passing mention of astrid-core is not one. */
const CORE_RULE_HEADER = /crates\/astrid-rules|canonical in (the )?astrid-core|decided by astrid-core/i
const CORE_RULES_CALL = /["'](?:@\/|(?:\.\.?\/)+)(?:lib\/)?core-rules\//

/** The leading comment block of a file, where a rule is named. */
export function header(source: string): string {
  const out: string[] = []
  for (const line of source.split(/\r?\n/).slice(0, 40)) {
    if (/^\s*(\/\/|\/\*|\*|$)/.test(line)) out.push(line)
    else break
  }
  return out.join("\n")
}

export function callsCoreRules(source: string): boolean {
  return CORE_RULES_CALL.test(withoutComments(source))
}

/** Files that name a core rule in their header and never call lib/core-rules/. */
export function unregisteredShadows(register: ShadowRegister, files: SourceFile[]): string[] {
  const known = new Set(register.files)
  return files
    .filter(
      (file) =>
        file.path.startsWith("lib/") &&
        !file.path.startsWith("lib/core-rules/") &&
        !known.has(file.path) &&
        CORE_RULE_HEADER.test(header(file.source)) &&
        !callsCoreRules(file.source),
    )
    .map((file) => file.path)
    .sort()
}

/** Every problem, as a message a person can act on. Empty means green. */
export function checkPatternHomes(
  register: PatternHomesRegister,
  files: SourceFile[],
  exists: (path: string) => boolean,
  /** Text of docs/specs/SHARED_PATTERNS.md; when given, every mount must be named in it. */
  surfacesDoc?: string,
): string[] {
  const problems: string[] = []

  for (const pattern of register.patterns) {
    const importers = outsideImporters(pattern, files)
    const allowed = new Set(pattern.allowed)
    for (const path of importers.filter((p) => !allowed.has(p))) {
      problems.push(
        `[${pattern.id}] ${path} imports the internals of "${pattern.description}" from outside its home. Use the pattern's home (${pattern.home.join(", ")}) instead of building it again.`,
      )
    }
    const now = new Set(importers)
    for (const path of pattern.allowed.filter((p) => !now.has(p))) {
      problems.push(`[${pattern.id}] ${path} no longer imports the internals. Remove it from "allowed" in tests/rules/pattern-homes.json: the budget only goes down.`)
    }
  }

  for (const pattern of register.patterns) {
    if (!pattern.mounts) continue
    const mounted = mountingFiles(pattern.mounts, files)
    const named = new Set(pattern.mounts.surfaces)
    for (const path of mounted.filter((p) => !named.has(p))) {
      problems.push(
        `[${pattern.id}] ${path} mounts "${pattern.description}" but its surface table does not name it. Add the surface (by layout, with the component that draws it) to docs/specs/SHARED_PATTERNS.md and "mounts.surfaces" in tests/rules/pattern-homes.json.`,
      )
    }
    const now = new Set(mounted)
    for (const path of pattern.mounts.surfaces.filter((p) => !now.has(p))) {
      problems.push(`[${pattern.id}] ${path} no longer mounts the pattern. Remove it from "mounts.surfaces" and the surface table.`)
    }
    if (surfacesDoc !== undefined) {
      for (const path of pattern.mounts.surfaces.filter((p) => !surfacesDoc.includes(p))) {
        problems.push(`[${pattern.id}] ${path} is in "mounts.surfaces" but docs/specs/SHARED_PATTERNS.md does not name it.`)
      }
    }
  }

  const shadows = register.coreRuleShadows
  for (const path of shadows.files.filter((p) => !exists(p))) {
    problems.push(`[core-rule-shadows] ${path} is gone. Remove it from the register and lower "budget".`)
  }
  if (shadows.files.length > shadows.budget) {
    problems.push(`[core-rule-shadows] ${shadows.files.length} files re-decide a core rule, budget is ${shadows.budget}. The count never rises: call lib/core-rules/ instead.`)
  }
  if (shadows.files.length < shadows.budget) {
    problems.push(`[core-rule-shadows] ${shadows.files.length} files left, budget is ${shadows.budget}. Lower "budget" in tests/rules/pattern-homes.json: it only goes down.`)
  }
  for (const path of unregisteredShadows(shadows, files)) {
    problems.push(`[core-rule-shadows] ${path} names a core rule in its header but never calls lib/core-rules/. Ask the core, do not decide it again in TypeScript.`)
  }
  problems.push(...checkStaleResponses(register.staleResponses, files))
  problems.push(...checkListProjectParity(register.listProjectParity, files.map(file => file.path)))
  return problems
}
