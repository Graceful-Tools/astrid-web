/**
 * ADEV-373 — risky migrations ask Jon for a one-tap approval in the task's comments.
 *
 * The detector widens (drops of indexes, constraints, types, views and functions; column type
 * changes; access grants; trigger bodies; anything it does not recognise), and a held migration
 * posts a Decision with a trade-off grid on the task, bound to the head sha.
 */
import { describe, expect, it } from 'vitest'
import { findDestructiveStatements } from '@/scripts/lib/destructive-migrations'
import { migrationApprovalSummary, migrationHold } from '@/scripts/lib/land-and-deploy'
import { buildApprovalRequestContent, parseApprovalRequest } from '@/lib/approvals'

const kinds = (sql: string) => findDestructiveStatements(sql).map(s => s.kind)

describe('ADEV-373 widened detector', () => {
  it.each([
    ['DROP INDEX "Task_x_idx"', 'DROP INDEX'],
    ['ALTER TABLE "Task" DROP CONSTRAINT "Task_fkey"', 'DROP CONSTRAINT'],
    ['DROP TYPE "Status"', 'DROP TYPE'],
    ['DROP VIEW "TaskView"', 'DROP VIEW'],
    ['DROP FUNCTION touch()', 'DROP FUNCTION'],
    ['ALTER TABLE "Task" ALTER COLUMN "n" TYPE BIGINT', 'ALTER COLUMN TYPE'],
    ['GRANT SELECT ON "Task" TO app_reader', 'GRANT'],
    ['ALTER ROLE app_reader WITH SUPERUSER', 'ALTER ROLE'],
    ['CREATE POLICY p ON "Task" USING (true)', 'CREATE POLICY'],
    ['ALTER POLICY p ON "Task" USING (true)', 'ALTER POLICY'],
  ])('flags %s', (sql, kind) => {
    expect(kinds(sql)).toContain(kind)
  })

  it('flags a trigger function body that deletes rows', () => {
    expect(
      kinds(`
        CREATE FUNCTION purge() RETURNS trigger AS $fn$
        BEGIN DELETE FROM "Stale"; RETURN NEW; END;
        $fn$ LANGUAGE plpgsql;
        CREATE TRIGGER purge AFTER UPDATE OR DELETE ON "Task" FOR EACH ROW EXECUTE FUNCTION purge();
      `),
    ).toContain('DELETE')
  })

  it('asks about a statement it does not recognise', () => {
    expect(kinds('REINDEX TABLE "Task"')).toEqual(['UNRECOGNISED'])
  })

  it('still passes the ordinary additive statements', () => {
    expect(
      kinds(`
        CREATE TABLE "W" ("id" TEXT NOT NULL, CONSTRAINT "W_pkey" PRIMARY KEY ("id"));
        ALTER TABLE "Task" ADD COLUMN "x" TEXT;
        CREATE UNIQUE INDEX "W_x" ON "W"("id");
        ALTER TABLE "Task" ADD CONSTRAINT "f" FOREIGN KEY ("x") REFERENCES "W"("id") ON DELETE CASCADE ON UPDATE CASCADE;
        ALTER TYPE "S" ADD VALUE 'new';
        CREATE TYPE "T" AS ENUM ('a');
      `),
    ).toEqual([])
  })
})

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)

describe('ADEV-373 approval comment', () => {
  const pending = [{ name: '20261129000000_grant_reader', sql: 'GRANT SELECT ON "Task" TO app_reader;' }]

  it('a GRANT holds the deploy and posts a Decision with a trade-off grid', () => {
    const hold = migrationHold(pending)
    expect(hold).toContain('GRANT')
    const summary = migrationApprovalSummary({ sha: SHA_A, hold: hold!, pending })
    expect(summary).toContain('**Decision:**')
    expect(summary).toMatch(/- \*\*1\.\*\* Ship now \(recommended\)|- \*\*1\.\*\* Ship now/)
    expect(summary).toContain('- **2.** Ship with a change')
    expect(summary).toContain('- **3.** Hold')
    for (const criterion of ['Data risk', 'Reversibility', 'User impact', 'Delay cost']) expect(summary).toContain(criterion)
    expect(summary.indexOf('We recommend')).toBeLessThan(summary.indexOf('| Option'))
  })

  it('a new push voids the approval: the card is bound to its own sha', () => {
    const summary = migrationApprovalSummary({ sha: SHA_A, hold: 'x', pending })
    const card = parseApprovalRequest(buildApprovalRequestContent({ action: 'migrate', sha: SHA_A }, summary))
    expect(card?.sha).toBe(SHA_A)
    expect(card?.sha).not.toBe(SHA_B)
  })
})
