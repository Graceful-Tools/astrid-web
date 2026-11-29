/**
 * The spill options of `get_agent_queue` (ADEV-452) as query parameters. The API owns what they
 * mean (lib/agent-queue-spill.ts); this only forwards them, and only when given.
 */
export function queueRoutingParams(args: { spillListIds?: unknown; capabilities?: unknown }): Record<string, string> {
  const out: Record<string, string> = {}
  for (const key of ['spillListIds', 'capabilities'] as const) {
    const value = args[key]
    if (Array.isArray(value) && value.length) out[key] = value.join(',')
  }
  return out
}
