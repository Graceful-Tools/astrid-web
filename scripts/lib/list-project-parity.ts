/**
 * The fourth register of `npm run check:pattern-homes` (ADEV-1687): a list and a project are two
 * sources for one pattern, so a settings piece built for one is owed to the other.
 *
 * Project settings shipped without agents because every agent piece took a list and nothing asked
 * whether a project needed it. Here every component in the settings and project folders says whom
 * it serves. A file that says nothing fails, so the question is asked before the file lands.
 */
export interface ParityEntry {
  path: string
  /**
   * `both`: takes either, or depends on neither. `list` / `project`: belongs to one, and `reason`
   * says why the other has no such thing. `owed`: the other needs it, and `task` builds it.
   */
  for: "both" | "list" | "project" | "owed"
  reason?: string
  task?: string
}

export interface ListProjectParityRegister {
  description: string
  /** Directories (trailing `/`) and files whose components must be listed. */
  roots: string[]
  /** Count of `owed`. Never rises; lower it when a piece serves both. */
  owedBudget: number
  files: ParityEntry[]
}

const TASK_ID = /^[A-Z][A-Z0-9]*-\d+$/
/** The register is JSON, so its types are not checked when it loads. */
const ANSWERS: unknown[] = ["both", "list", "project", "owed"]
const REGISTER = '"listProjectParity" in tests/rules/pattern-homes.json'

export function checkListProjectParity(register: ListProjectParityRegister, paths: string[]): string[] {
  const problems: string[] = []
  const inRoots = (path: string) =>
    path.endsWith(".tsx") && register.roots.some(root => (root.endsWith("/") ? path.startsWith(root) : path === root))
  const present = new Set(paths.filter(inRoots))
  const listed = new Map(register.files.map(entry => [entry.path, entry]))

  for (const path of [...present].filter(path => !listed.has(path)).sort()) {
    problems.push(
      `[list-project-parity] ${path} does not say whether it serves a list, a project or both. What one has, the other has. First look for the piece that already does this for the other and make that one take either. Then add this file to ${REGISTER}: "both", or "list"/"project" with the reason the other has no such thing.`,
    )
  }
  for (const entry of register.files) {
    if (!present.has(entry.path)) {
      problems.push(`[list-project-parity] ${entry.path} is gone. Remove it from ${REGISTER}.`)
    }
    if (!ANSWERS.includes(entry.for)) {
      problems.push(`[list-project-parity] ${entry.path} has "for": ${JSON.stringify(entry.for) ?? "nothing"}. It must be "both", "list", "project" or "owed".`)
    }
    if ((entry.for === "list" || entry.for === "project") && !entry.reason?.trim()) {
      problems.push(`[list-project-parity] ${entry.path} serves only a ${entry.for} and gives no "reason". Say why the other has no such thing, or make it serve both.`)
    }
    if (entry.for === "owed" && !TASK_ID.test(entry.task ?? "")) {
      problems.push(`[list-project-parity] ${entry.path} is owed to the other and names no "task" that builds it.`)
    }
  }
  const owed = register.files.filter(entry => entry.for === "owed").length
  if (owed > register.owedBudget) {
    problems.push(`[list-project-parity] ${owed} pieces are owed, budget is ${register.owedBudget}. The count never rises: build the new piece for both.`)
  }
  if (owed < register.owedBudget) {
    problems.push(`[list-project-parity] ${owed} pieces are owed, budget is ${register.owedBudget}. Lower "owedBudget": it only goes down.`)
  }
  return problems
}
