/**
 * RATCHET (ADEV-1722): the app is moving to Prisma 8 (docs/architecture/PRISMA_8_MIGRATION.md), and
 * the number of files on the Prisma 7 client never rises meanwhile.
 *
 * WHEN THIS FAILS because a new file uses Prisma 7: write its queries on Prisma 8 instead. The worked
 * example in that document shows how. Raise CEILING only for a file that has to share a Prisma 7
 * transaction, or that splits one that already counted, and say so in the commit message.
 */
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { repoFiles } from '@/tests/helpers/repo-files'

/** Files that import the Prisma 7 client or its types. Lower it when a file moves. */
const CEILING = 337

/**
 * How far the count may fall below CEILING before this asks for a lower one. Not zero, because steps
 * 4 to 9 run at the same time: two pull requests that each move one file both write the same lower
 * number, and the second to merge would turn `main` red for good news.
 */
const SLACK = 5

const FOLDERS = ['app', 'components', 'e2e', 'hooks', 'lib', 'mcp', 'scripts', 'services', 'types']
const PRISMA_7 = /(?:from|import|import\(|require\()\s*['"](?:@prisma\/client|(?:@|\.{1,2})\/(?:[\w./-]*\/)?lib\/prisma)(?:\.[jt]s)?['"]/

const onPrisma7 = FOLDERS
  .flatMap(folder => repoFiles(join(process.cwd(), folder), /\.[cm]?[jt]sx?$/))
  .filter(file => PRISMA_7.test(readFileSync(file, 'utf8')))

describe('files on the Prisma 7 client (ADEV-1722)', () => {
  it('do not grow in number', () => {
    expect(onPrisma7.length, 'A new file imports the Prisma 7 client. Use Prisma 8: lib/prisma8.ts').toBeLessThanOrEqual(CEILING)
  })

  it('are counted closely', () => {
    expect(onPrisma7.length, `Lower CEILING to ${onPrisma7.length}`).toBeGreaterThanOrEqual(CEILING - SLACK)
  })

  it('are none of the scripts, the MCP server, the hooks or the e2e helpers (ADEV-1728)', () => {
    const back = onPrisma7.map(file => relative(process.cwd(), file)).filter(file => /^(?:scripts|mcp|hooks|e2e)\//.test(file))
    // These two only name the import, in a message and a comment.
    expect(back.sort()).toEqual(['scripts/check-reuse.ts', 'scripts/lib/prisma-client-freshness.ts'])
  })

  it('leave the error codes to lib/prisma-errors.ts, where Prisma 8 is understood too', () => {
    const own = ['app', 'lib', 'mcp', 'services']
      .flatMap(folder => repoFiles(join(process.cwd(), folder), /\.tsx?$/))
      .filter(file => /['"]P20(?:02|25)['"]/.test(readFileSync(file, 'utf8')))
      .map(file => relative(process.cwd(), file))
    expect(own).toEqual(['lib/prisma-errors.ts'])
  })

  it.each([
    [`import { prisma } from '@/lib/prisma'`, true],
    [`import type { Prisma } from "@prisma/client"`, true],
    [`const { prisma } = await import('../lib/prisma')`, true],
    [`import { withScriptPrisma } from './lib/script-prisma'`, false],
    [`import { getPrisma8 } from '@/lib/prisma8'`, false],
    [`import { definedOnly } from '@/lib/prisma-values'`, false],
    [`import { isUniqueConstraintError } from '@/lib/prisma-errors'`, false],
  ])('reads %s', (line, counts) => {
    expect(PRISMA_7.test(line)).toBe(counts)
  })
})
