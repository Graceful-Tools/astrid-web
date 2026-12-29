#!/usr/bin/env tsx
/**
 * npm run sizes:lower: lock in the lines an extraction took out (ADEV-1475).
 *
 * Lowers each limit in tests/rules/oversized-files-ratchet.test.ts to its file's
 * size today. It never raises one: a file over its limit is listed and the
 * command fails.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { lowerSizeLimits, measureFile, SIZE_LIMITS_FILE } from './lib/size-limits'

const root = process.cwd()
const path = join(root, SIZE_LIMITS_FILE)
const before = readFileSync(path, 'utf8')
const { source, lowered, over, missing } = lowerSizeLimits(before, measureFile(root))

if (source !== before) writeFileSync(path, source)
for (const { file, limit, actual } of lowered) console.log(`✅ ${file}: ${limit} → ${actual}`)
if (lowered.length === 0) console.log('Nothing shrank: no limit changed.')
for (const { file, limit, actual } of over) {
  console.log(`⚠️  ${file}: ${actual} lines, limit ${limit}. Not raised: take the next piece out of the file.`)
}
for (const file of missing) console.log(`⚠️  ${file} is gone. If it was renamed, move its limit to the new path.`)
process.exit(over.length + missing.length > 0 ? 1 : 0)
