/**
 * One JSON line per event. Never what a message says, and never a token: every secret this
 * process holds is registered here and replaced, in case a library's error text repeats one.
 */

export type Log = (level: 'info' | 'warn' | 'error', event: string, details?: Record<string, unknown>) => void

const secrets = new Set<string>()

/** Keep `value` out of the log. Returns a function that forgets it again. */
export function keepSecret(value: string | undefined): () => void {
  if (!value) return () => {}
  secrets.add(value)
  return () => void secrets.delete(value)
}

export const log: Log = (level, event, details = {}) => {
  let line = JSON.stringify({ time: new Date().toISOString(), level, event, ...details })
  for (const secret of secrets) line = line.replaceAll(secret, '[secret]')
  process.stdout.write(`${line}\n`)
}

/** An error in one short line. */
export const reason = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').slice(0, 300)
