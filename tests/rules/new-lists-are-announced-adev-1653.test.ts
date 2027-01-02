/**
 * ADEV-1653: creating a list ends with `afterListCreated`, which clears the cached list sets of
 * everyone on it and tells their open apps. Copy, import and email each wrote the row without it,
 * so the new list was missing from the sidebar for up to five minutes.
 *
 * Counted per file: a second create added beside an announced one fails too.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PRISMA8_CREATES, prisma8Write } from '@/tests/helpers/prisma8-writes'

const ROOT = join(__dirname, '..', '..')
const SCANNED = ['app', 'lib', 'services', 'mcp']

/** Files that create lists and may skip it, with the reason. */
const ALLOWED: Record<string, string> = {
  'lib/default-lists.ts': 'runs while the account is being created, when none are cached; its other callers announce (ADEV-1743)',
}

/** On Prisma 7, on Prisma 8, and through the helper that claims a new list's picture (ADEV-1770). */
const CREATE = new RegExp(
  [String.raw`\.taskList\s*\.(?:create|upsert)\(`, prisma8Write(['TaskList'], PRISMA8_CREATES).source, String.raw`\bcreateListWithImageOwnership\(`].join('|'),
  'g',
)
const ANNOUNCE = /\bafterListCreated\(/g
/** Lists mirrored from GitHub in bulk belong to one person, whose cached sets are cleared directly. */
const CREATE_MANY = /\.taskList\s*\.(?:createMany|createManyAndReturn)\(/g
const CLEAR = /\binvalidate\.(?:userLists|userListsAllVersions)\(|\bafterListCreated\(/g

const matches = (source: string, pattern: RegExp) => source.match(pattern)?.length ?? 0

/** The file with its comments taken out, so naming the function in prose does not count. */
const code = (file: string) => readFileSync(join(ROOT, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '')

const unannounced = (source: string) =>
  matches(source, CREATE) > matches(source, ANNOUNCE) || matches(source, CREATE_MANY) > matches(source, CLEAR)

const offenders = SCANNED.flatMap(dir =>
  readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
    .filter(name => /\.tsx?$/.test(name) && !name.includes('node_modules'))
    .map(name => join(dir, name).split('\\').join('/')),
).filter(file => unannounced(code(file)))

describe('every list creation is announced (ADEV-1653)', () => {
  it('recognises one that is not', () => {
    expect(unannounced('await prisma.taskList.create({ data })')).toBe(true)
    expect(unannounced('await tx.taskList.create({ data }); await tx.taskList.create({ data }); await afterListCreated({})')).toBe(true)
    expect(unannounced('await prisma.taskList.createMany({ data })')).toBe(true)
    expect(unannounced(`await db.orm.public.TaskList.select('id').create({ name })`)).toBe(true)
    expect(unannounced('await createListWithImageOwnership(imageUrl, userId, models => newList(models).create({ name }))')).toBe(true)
    expect(unannounced('await prisma.taskList.create({ data }); await afterListCreated({})')).toBe(false)
  })

  it('has no create without afterListCreated, and no exception that is no longer one', () => {
    expect(
      offenders.sort(),
      'Call afterListCreated (services/list-update.service.ts) once the list and its members are written.',
    ).toEqual(Object.keys(ALLOWED).sort())
  })
})
