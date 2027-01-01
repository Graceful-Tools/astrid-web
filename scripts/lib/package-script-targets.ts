/**
 * Which files do `package.json` scripts name, and do they exist? (ADEV-1652)
 *
 * npm resolves a script's target only when somebody runs it, so a deleted file
 * leaves a command that looks available and fails on use. Run from
 * `npm run check:docs` beside the script inventory, which answers the opposite
 * question (who references this file?).
 */
import { existsSync } from "node:fs"
import { join, posix } from "node:path"

const FILE_ARGUMENT = /^[\w@./[\]-]+\.(?:[cm]?[jt]sx?|json|ps1|sh)$/

/** Repository-relative files a script's command line names, in order. */
export function scriptFileTargets(command: string): string[] {
  const targets: string[] = []
  let directory = "."
  // Quoted text is inline code or a pattern, not a file this command opens.
  const unquoted = command.replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, " ")
  for (const step of unquoted.split(/&&|\|\||[;|]/)) {
    const words = step.trim().split(/\s+/)
    if (words[0] === "cd" && words[1]) {
      directory = posix.join(directory, words[1])
      continue
    }
    // `rm` names files that are allowed to be gone.
    if (words[0] === "rm") continue
    for (const word of words) {
      if (FILE_ARGUMENT.test(word)) targets.push(posix.join(directory, word))
    }
  }
  return targets
}

export function missingScriptTargets(root: string, scripts: Record<string, string>): string[] {
  return Object.entries(scripts).flatMap(([name, command]) =>
    scriptFileTargets(command)
      .filter(target => !existsSync(join(root, target)))
      .map(target => `package.json -> "${name}" names ${target}, which does not exist`),
  )
}
