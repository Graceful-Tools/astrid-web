/**
 * Posix-spelled paths for the predeploy checks (ADEV-810).
 *
 * The checks key files by their repo-relative path: baselines, Map keys, `/^app\//`
 * patterns, route families. Those keys are forward-slash. A path built with the host
 * separator (a `globSync` match, a `path.join`) is `tests\api\x.test.ts` on Windows and
 * never matches, so on Windows every baselined file read as new, every v1 route family as
 * untriaged, and 86 imported modules as orphans. Normalise at the boundary, here.
 * See also `repoRelativePath` (AWTD-865), which does the same for an absolute path.
 */
import path from 'node:path'

/** `value` with the host separator (or the one given, for tests) replaced by `/`. */
export function toPosixPath(value: string, separator: string = path.sep): string {
  return separator === '/' ? value : value.split(separator).join('/')
}

/**
 * The file in `known` (posix repo-relative paths) that `spec`, imported from `importer`,
 * resolves to — or null for a package import or an unknown target. Always posix: host
 * `join`/`normalize` produced backslash paths on Windows that `known` never holds.
 */
export function resolveImportSpecifier(spec: string, importer: string, known: ReadonlySet<string>): string | null {
  const posix = path.posix
  let base: string
  if (spec.startsWith('@/')) base = spec.slice(2)
  else if (spec.startsWith('.')) base = posix.normalize(posix.join(posix.dirname(importer), spec))
  else return null

  for (const ext of ['.ts', '.tsx', '.js', '.mjs', '']) {
    if (known.has(base + ext)) return base + ext
  }
  for (const ext of ['.ts', '.tsx', '.js']) {
    const index = posix.join(base, `index${ext}`)
    if (known.has(index)) return index
  }
  return null
}
