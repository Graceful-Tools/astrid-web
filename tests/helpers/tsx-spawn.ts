/**
 * Run a script through tsx from a test, on every platform (ADEV-815, task e4d3f698).
 *
 * Never spawn a bare `npx` without a shell: on Windows it is a `.cmd` shim, and since the
 * CVE-2024-27980 fix Node refuses to run one without a shell, so the spawn fails with ENOENT.
 * Running the current Node binary on tsx's CLI entry needs neither the shim nor a shell, and
 * skips npx's own startup on every platform.
 */
import {
  execFileSync,
  spawnSync,
  type ExecFileSyncOptions,
  type SpawnSyncOptions,
  type SpawnSyncReturns,
} from 'node:child_process'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

/** tsx's CLI entry, resolved from this repo's node_modules. */
export const TSX_CLI = require.resolve('tsx/cli')

/** The command and arguments that run `tsx <args>`. */
export function tsxCommand(args: readonly string[]): { command: string; args: string[] } {
  return { command: process.execPath, args: [TSX_CLI, ...args] }
}

/** `spawnSync('npx', ['tsx', ...args])`, without npx. */
export function runTsxSync(
  args: readonly string[],
  options: SpawnSyncOptions & { encoding: BufferEncoding },
): SpawnSyncReturns<string>
export function runTsxSync(args: readonly string[], options?: SpawnSyncOptions): SpawnSyncReturns<string | Buffer>
export function runTsxSync(args: readonly string[], options?: SpawnSyncOptions): SpawnSyncReturns<string | Buffer> {
  const { command, args: argv } = tsxCommand(args)
  return spawnSync(command, argv, options)
}

/** `execFileSync('npx', ['tsx', ...args])`, without npx. Throws on a non-zero exit, as it does. */
export function execTsxSync(
  args: readonly string[],
  options: ExecFileSyncOptions & { encoding: BufferEncoding },
): string
export function execTsxSync(args: readonly string[], options?: ExecFileSyncOptions): string | Buffer
export function execTsxSync(args: readonly string[], options?: ExecFileSyncOptions): string | Buffer {
  const { command, args: argv } = tsxCommand(args)
  return execFileSync(command, argv, options)
}
