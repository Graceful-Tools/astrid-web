// @vitest-environment node
/**
 * RED for ADEV-810 — predeploy's path checks failed on Windows.
 *
 * On a Windows 11 machine, at a commit that was green on macOS, three checks went red for
 * reasons unrelated to the change under test. Each built a path with the HOST separator and
 * compared it with a forward-slash key:
 *
 *   check-test-clock         `tests\api\x.test.ts` never matched the baseline's `tests/api/x.test.ts`
 *   check-test-risk-controls `split('/')` never split `app\api\v1\users\…`, so every family was untriaged
 *   check-unimported         host `join`/`normalize` resolved `./TaskManager/X` to `components\TaskManager\X`,
 *                            which the posix `known` set never holds: 86 modules "nothing imports"
 *
 * As with AWTD-865 (repo-relative-path.test.ts), a test that only exercised the host's own
 * separator passes on macOS for as long as the bug exists. So the separator is injected, and
 * the resolver runs with `node:path` replaced by its win32 flavour.
 */
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('node:path', async () => {
  const actual = await vi.importActual<typeof import('node:path')>('node:path')
  return { ...actual.win32, default: actual.win32 }
})

const { toPosixPath, resolveImportSpecifier } = await import('@/scripts/lib/posix-path')

describe('toPosixPath (ADEV-810)', () => {
  it('turns a Windows glob match into the baseline key', () => {
    expect(toPosixPath('tests\\api\\v1-tasks.test.ts', '\\')).toBe('tests/api/v1-tasks.test.ts')
  })

  it('leaves a posix path alone', () => {
    expect(toPosixPath('tests/api/v1-tasks.test.ts', '/')).toBe('tests/api/v1-tasks.test.ts')
  })

  it('uses the host separator by default (win32 here, by the mock)', () => {
    expect(path.sep).toBe('\\')
    expect(toPosixPath('app\\api\\v1\\users\\[userId]\\profile\\route.ts')).toBe(
      'app/api/v1/users/[userId]/profile/route.ts'
    )
  })
})

describe('resolveImportSpecifier on Windows (ADEV-810)', () => {
  const known = new Set([
    'components/TaskManagerView.tsx',
    'components/TaskManager/DesktopSettingsDetailPane.tsx',
    'lib/list-permissions.ts',
    'lib/i18n/index.ts',
  ])

  it('resolves a relative import into a subfolder', () => {
    expect(resolveImportSpecifier('./TaskManager/DesktopSettingsDetailPane', 'components/TaskManagerView.tsx', known)).toBe(
      'components/TaskManager/DesktopSettingsDetailPane.tsx'
    )
  })

  it('resolves a parent-relative import', () => {
    expect(resolveImportSpecifier('../../lib/list-permissions', 'components/TaskManager/DesktopSettingsDetailPane.tsx', known)).toBe(
      'lib/list-permissions.ts'
    )
  })

  it('resolves a folder import to its index', () => {
    expect(resolveImportSpecifier('@/lib/i18n', 'components/TaskManagerView.tsx', known)).toBe('lib/i18n/index.ts')
    expect(resolveImportSpecifier('../lib/i18n', 'components/TaskManagerView.tsx', known)).toBe('lib/i18n/index.ts')
  })

  it('ignores a package import', () => {
    expect(resolveImportSpecifier('react', 'components/TaskManagerView.tsx', known)).toBeNull()
  })
})
