#!/usr/bin/env tsx
/**
 * check:pattern-homes — a pattern is built once, and a core rule is decided once (ADEV-949).
 *
 * Run by `npm run check:reuse`. Registers: tests/rules/pattern-homes.json.
 * Documented under Enforcement in docs/CODE_REUSE_AND_CONSISTENCY.md.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join, relative, sep } from "node:path"

import { checkPatternHomes, type PatternHomesRegister, type SourceFile } from "./lib/pattern-homes"

const ROOTS = ["components", "hooks", "app", "lib", "contexts", "mcp", "services", "packages", "pages"]

function walk(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.tsx?$/.test(entry.name) && !/\.(test|spec)\./.test(entry.name)) out.push(full)
  }
}

const rootIndex = process.argv.indexOf("--root")
const root = rootIndex >= 0 ? process.argv[rootIndex + 1] : process.cwd()
const register = JSON.parse(readFileSync(join(root, "tests/rules/pattern-homes.json"), "utf8")) as PatternHomesRegister

const paths: string[] = []
for (const dir of ROOTS) if (existsSync(join(root, dir))) walk(join(root, dir), paths)
const files: SourceFile[] = paths.map((p) => ({ path: relative(root, p).split(sep).join("/"), source: readFileSync(p, "utf8") }))

const doc = join(root, "docs/specs/SHARED_PATTERNS.md")
const problems = checkPatternHomes(register, files, (p) => existsSync(join(root, p)), existsSync(doc) ? readFileSync(doc, "utf8") : undefined)
console.log("\n🏠 check:pattern-homes — one home per pattern, one decider per core rule (ADEV-949)\n")
if (problems.length === 0) {
  console.log(`✅ ${register.patterns.length} pattern homes held; ${register.coreRuleShadows.files.length}/${register.coreRuleShadows.budget} core-rule shadows; ${register.staleResponses.allowed.length} files still guard late answers by hand; ${register.listProjectParity.owedBudget} settings pieces owed between lists and projects.`)
  process.exit(0)
}
for (const problem of problems) console.log(`⚠️  ${problem}`)
console.log(`\n${problems.length} problem(s).`)
process.exit(1)
