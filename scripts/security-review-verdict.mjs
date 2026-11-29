#!/usr/bin/env node
/**
 * The agent-security-review workflow's decisions (ADEV-372). Logic: scripts/lib/security-review-verdict.mjs.
 *
 *   node scripts/security-review-verdict.mjs tripwire <diff.patch>
 *       exit 1 and print the reason when the diff must not reach a model
 *   node scripts/security-review-verdict.mjs schema
 *       print the JSON Schema the reviewer answers in
 *   node scripts/security-review-verdict.mjs decide <result.json|-> --head <sha> --run-url <url> --comment <out.md> [--reason <text>]
 *       write the PR comment; exit 0 only for pass with low or medium risk
 *       ("-" with --reason records a fail-closed decision without a model result)
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { REVIEW_SCHEMA, comment, decide, tripwire } from './lib/security-review-verdict.mjs'

const [command, file, ...rest] = process.argv.slice(2)
const flag = name => {
  const index = rest.indexOf(name)
  return index >= 0 ? rest[index + 1] : undefined
}

if (command === 'schema') {
  process.stdout.write(JSON.stringify(REVIEW_SCHEMA))
} else if (command === 'tripwire') {
  const reason = tripwire(readFileSync(file, 'utf8'))
  if (reason) {
    console.log(reason)
    process.exit(1)
  }
} else if (command === 'decide') {
  const forced = flag('--reason')
  const decision =
    file === '-'
      ? { green: false, verdict: 'fail', risk: 'high', summary: '', findings: [], reason: forced ?? 'no review ran' }
      : decide(readFileSync(file, 'utf8'))
  writeFileSync(flag('--comment'), comment(decision, { headSha: flag('--head') ?? 'unknown', runUrl: flag('--run-url') ?? '' }))
  console.log(`agent-security-review: ${decision.verdict} (risk: ${decision.risk}): ${decision.reason}`)
  process.exit(decision.green ? 0 : 1)
} else {
  console.error('usage: security-review-verdict.mjs tripwire <diff> | schema | decide <result.json|-> --head <sha> --run-url <url> --comment <out>')
  process.exit(2)
}
