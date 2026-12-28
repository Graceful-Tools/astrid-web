/**
 * Lists as an assistant needs them: id and name, findable by name (ADEV-1364).
 *
 * GET /api/v1/lists carries every member, invite and description, which for an account with many
 * lists is more than a model can open. Used by the MCP tool `get_lists` and by the Astrid the
 * server runs. A leaf on purpose, with no imports: the standalone stdio MCP build compiles it.
 */

export const DEFAULT_LIST_LIMIT = 100

export interface FindListsOptions {
  /** Part of a name, in any case. Every word must appear. */
  search?: string
  limit?: number
  /** Return the lists whole instead of id and name. */
  full?: boolean
}

export function findLists<L extends { id: string; name: string }>(
  lists: readonly L[],
  { search, limit, full }: FindListsOptions = {},
): { lists: Array<L | { id: string; name: string }>; total: number; hasMore: boolean } {
  const words = (search ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  const found = lists.filter(list => words.every(word => list.name.toLowerCase().includes(word)))
  const size = typeof limit === 'number' && limit >= 1 ? Math.floor(limit) : full ? found.length : DEFAULT_LIST_LIMIT
  const page = found.slice(0, size)
  return {
    lists: full ? page : page.map(({ id, name }) => ({ id, name })),
    total: found.length,
    hasMore: found.length > page.length,
  }
}
