/**
 * Fails unless the named test ran and passed (ADEV-1467). Vitest reports a skipped test as a
 * success, so a green run alone does not say that a test which only runs on Windows did run.
 *
 *   node scripts/require-test-passed.mjs <vitest JSON report> <exact test title>
 */
import { readFileSync } from 'node:fs'

const [report, title] = process.argv.slice(2)
if (!report || !title) {
  console.error('Usage: require-test-passed.mjs <vitest JSON report> <exact test title>')
  process.exit(2)
}

const { testResults } = JSON.parse(readFileSync(report, 'utf8'))
const found = testResults.flatMap(file => file.assertionResults).filter(test => test.title === title)
const statuses = found.map(test => test.status).join(', ') || 'missing'
if (found.length !== 1 || found[0].status !== 'passed') {
  console.error(`"${title}" must run once and pass, but it was: ${statuses}`)
  process.exit(1)
}
console.log(`"${title}" passed`)
