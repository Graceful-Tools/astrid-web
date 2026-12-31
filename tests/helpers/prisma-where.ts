/** Enough of Prisma's `where` to answer a route's queries from an in-memory roster. */
export function matchesWhere(record: Record<string, unknown>, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, want]) => {
    if (key === 'AND') return (want as Record<string, unknown>[]).every(w => matchesWhere(record, w))
    if (key === 'OR') return (want as Record<string, unknown>[]).some(w => matchesWhere(record, w))
    const value = record[key]
    if (want === null || typeof want !== 'object') return value === want
    const filter = want as { in?: unknown[]; contains?: string; some?: Record<string, unknown> }
    if (filter.in) return filter.in.includes(value)
    if (filter.contains !== undefined) return String(value).toLowerCase().includes(filter.contains.toLowerCase())
    if (filter.some) return (value as Record<string, unknown>[]).some(v => matchesWhere(v, filter.some!))
    if ('not' in want) return value !== (want as { not: unknown }).not
    // A to-one relation: `{ project: { ownerId } }` matches nothing when there is no project.
    if (value === null) return false
    if (typeof value === 'object') return matchesWhere(value as Record<string, unknown>, want as Record<string, unknown>)
    throw new Error(`unsupported filter on ${key}: ${JSON.stringify(want)}`)
  })
}
