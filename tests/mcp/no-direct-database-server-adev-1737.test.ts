/**
 * ADEV-1737: the token-based MCP server (mcp-server-v2) read the database directly, with its own
 * copy of the list checks, and a call with no list id got past them. Nothing ran it, so it was
 * deleted. The MCP server that remains asks the HTTP API, where those checks live. Keep it so.
 */
import { describe, expect, it } from 'vitest'
import { globSync, readFileSync } from 'node:fs'

const files = globSync('mcp/**/*.{ts,js}')

describe('the standalone MCP server never opens the database (ADEV-1737)', () => {
  it('finds the MCP code to check', () => {
    expect(files).toContain('mcp/mcp-server-oauth.ts')
  })

  it('imports no Prisma client anywhere in mcp/', () => {
    const direct = files.filter(file => /lib\/prisma["']|@prisma\/client/.test(readFileSync(file, 'utf8')))
    expect(direct).toEqual([])
  })
})
