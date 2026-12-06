/**
 * ADEV-602: every extension a migration creates is allow-listed on Azure.
 *
 * Azure Database for PostgreSQL Flexible Server refuses `CREATE EXTENSION` for anything not
 * named in the server's `azure.extensions` parameter. The first smoke deploy to get past the
 * template (run 7, 2026-12-06) failed in the migrator because `pg_trgm` was not listed. A
 * migration that adds an extension has to add it to deploy/azure/main.bicep as well.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()
const MIGRATIONS = join(ROOT, 'prisma/migrations')
const BICEP = join(ROOT, 'deploy/azure/main.bicep')

function migrationSql(): string[] {
  return readdirSync(MIGRATIONS)
    .map((dir) => join(MIGRATIONS, dir, 'migration.sql'))
    .filter((file) => {
      try {
        return statSync(file).isFile()
      } catch {
        return false
      }
    })
    .map((file) => readFileSync(file, 'utf8'))
}

function createdExtensions(): string[] {
  const found = new Set<string>()
  const pattern = /CREATE\s+EXTENSION\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([A-Za-z0-9_]+)"?/gi
  for (const sql of migrationSql()) {
    for (const match of sql.matchAll(pattern)) found.add(match[1].toUpperCase())
  }
  return [...found].sort()
}

function allowListed(): string[] {
  const bicep = readFileSync(BICEP, 'utf8')
  const block = bicep.match(/name:\s*'azure\.extensions'[\s\S]*?value:\s*'([^']*)'/)
  if (!block) return []
  return block[1]
    .split(',')
    .map((name) => name.trim().toUpperCase())
    .filter(Boolean)
}

describe('Azure Postgres extension allow-list (ADEV-602)', () => {
  it('finds the extensions the migrations create', () => {
    expect(createdExtensions()).toContain('PG_TRGM')
  })

  it('allow-lists every one of them in main.bicep', () => {
    const missing = createdExtensions().filter((name) => !allowListed().includes(name))
    expect(missing, 'add these to azure.extensions in deploy/azure/main.bicep').toEqual([])
  })
})
