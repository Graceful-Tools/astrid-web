/**
 * Build the Prisma 8 contract from prisma/schema.prisma (ADEV-1720).
 *
 * Prisma 8 runs beside Prisma 7 during the move, and Prisma 7 still owns the schema and the
 * migrations. So this reads the same schema and writes generated/prisma8/contract.{json,d.ts},
 * which lib/prisma8.ts loads. The output is generated, like the Prisma 7 client: it is not
 * committed, and this runs right after every `prisma generate` (postinstall, db:generate, build).
 *
 * It opens no database connection. Plain `node` runs it, because the Docker image's install step
 * runs it before the rest of the repo is copied in.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { postgres15, postgresDriver, prisma7Schema } from '@prisma/orm-postgres/config'
import { createPostgresControlClient } from '@prisma/orm-postgres/control'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SCHEMA = path.join(ROOT, 'prisma/schema.prisma')
const OUTPUT = path.join(ROOT, 'generated/prisma8/contract.json')

/**
 * Prisma 8 cannot read an index with a raw operator class. Those are search's trigram indexes
 * (AWTD-1452): they change how fast a query runs, never what it returns, so the contract omits them.
 */
const RAW_OPERATOR_INDEX = /^\s*@@index\(.*ops: raw\("gin_trgm_ops"\).*$\n?/gm

const scratch = mkdtempSync(path.join(tmpdir(), 'prisma8-contract-'))
try {
  const readable = path.join(scratch, 'schema.prisma')
  writeFileSync(readable, readFileSync(SCHEMA, 'utf8').replace(RAW_OPERATOR_INDEX, ''))

  const { source } = prisma7Schema(readable, { requiredCapabilities: [...postgres15, ...postgresDriver] })
  const client = createPostgresControlClient()
  try {
    const result = await client.emit({
      contractConfig: { source, output: OUTPUT, typesModule: '@prisma/orm-postgres/contract-types' },
    })
    if (!result.ok) {
      console.error('❌ Prisma 8 contract failed:', JSON.stringify(result.failure, null, 2))
      process.exitCode = 1
    } else {
      // emit() returns the two files' text; writing them is the caller's job.
      mkdirSync(path.dirname(OUTPUT), { recursive: true })
      writeFileSync(OUTPUT, result.value.contractJson)
      writeFileSync(OUTPUT.replace(/\.json$/, '.d.ts'), result.value.contractDts)
      console.log(`✔ Generated Prisma 8 contract to ${path.relative(ROOT, OUTPUT)}`)
    }
  } finally {
    await client.close()
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
