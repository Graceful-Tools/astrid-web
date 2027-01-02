/**
 * Start and stop `next start` from a script (ADEV-1748).
 *
 * Node runs Next's own entry file, never `npx next`: killing npx stops the wrapper and leaves
 * the server holding its port.
 */
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'

export function startNextServer(port: string, options: SpawnOptions = {}): ChildProcess {
  return spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', port], { stdio: 'ignore', ...options })
}

/** Resolves once the process has exited, so its port is free. Forces it after `graceMs`. */
export async function stopServer(server: ChildProcess | null, graceMs = 10_000): Promise<void> {
  if (!server || server.exitCode !== null || server.signalCode !== null) return
  await new Promise<void>(resolve => {
    const force = setTimeout(() => server.kill('SIGKILL'), graceMs)
    server.once('exit', () => {
      clearTimeout(force)
      resolve()
    })
    server.kill('SIGTERM')
  })
}
