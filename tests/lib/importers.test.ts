import { describe, it, expect } from 'vitest'
import { parseCsv } from '@/lib/importers/csv-parse'
import { parseLinearExport } from '@/lib/importers/linear'
import { parseGenericCsv } from '@/lib/importers/generic-csv'
import { importRequestId } from '@/lib/importers/dedup'
import { toCsv } from '@/lib/csv'

describe('ADEV-715 importers', () => {
  describe('parseCsv', () => {
    it('reads quoted commas, doubled quotes, line breaks, CRLF and a BOM', () => {
      const text = '﻿a,b\r\n"x, y","say ""hi"""\r\n"line\nbreak",z\r\n\r\n'
      expect(parseCsv(text)).toEqual([
        ['a', 'b'],
        ['x, y', 'say "hi"'],
        ['line\nbreak', 'z'],
      ])
    })

    it('round-trips what lib/csv.ts writes', () => {
      const rows = [{ t: 'a,b', d: 'q"uote\nnext' }]
      expect(parseCsv(toCsv(['t', 'd'], rows))).toEqual([['t', 'd'], ['a,b', 'q"uote\nnext']])
    })
  })

  describe('parseLinearExport', () => {
    const csv = [
      'ID,Title,Description,Status,Priority,Project,Labels,Assignee,Due Date',
      'ENG-1,Fix login,"Steps, here",In Progress,Urgent,Auth,"Bug, Security",ann@x.com,2026-12-24',
      'ENG-2,Old thing,,Done,Low,Auth,,,',
      'ENG-3,Dropped,,Canceled,Medium,,,,',
      'ENG-4,,,Todo,High,,,,',
    ].join('\n')

    it('maps fields and turns project and labels into lists', () => {
      const { rows, warnings } = parseLinearExport(csv)
      expect(rows).toHaveLength(3)
      expect(rows[0]).toMatchObject({
        externalId: 'ENG-1',
        title: 'Fix login',
        description: 'Steps, here',
        priority: 3,
        completed: false,
        assignee: 'ann@x.com',
        lists: ['Auth', 'Bug', 'Security'],
        dueDate: '2026-12-24T00:00:00.000Z',
      })
      expect(rows[1]).toMatchObject({ completed: true, priority: 0 })
      expect(rows[2].completed).toBe(true)
      expect(warnings).toEqual(['Row 4: skipped, no title.'])
    })

    it('refuses a file with no Title column', () => {
      const { rows, warnings } = parseLinearExport('a,b\n1,2')
      expect(rows).toEqual([])
      expect(warnings[0]).toMatch(/Linear export/)
    })
  })

  describe('parseGenericCsv', () => {
    it('accepts alternate header spellings and warns on a bad date', () => {
      const { rows, warnings } = parseGenericCsv('Name,Notes,Due,Done,Lists,Priority\nBuy milk,2%,soon,yes,Home; Errands,2')
      expect(rows[0]).toMatchObject({
        title: 'Buy milk',
        description: '2%',
        dueDate: null,
        completed: true,
        lists: ['Home', 'Errands'],
        priority: 2,
      })
      expect(warnings[0]).toMatch(/due date "soon"/)
    })

    it('needs a title column', () => {
      expect(parseGenericCsv('foo\nbar').warnings[0]).toMatch(/title/)
    })
  })

  describe('importRequestId', () => {
    const row = { line: 1, externalId: 'ENG-1', title: 't', description: null, priority: 0, dueDate: null, completed: false, assignee: null, lists: [] }

    it('is stable, fits the 8-128 idempotency bounds, and differs per user and source id', () => {
      const a = importRequestId('u1', 'linear', row)
      expect(importRequestId('u1', 'linear', row)).toBe(a)
      expect(a.length).toBeGreaterThanOrEqual(8)
      expect(a.length).toBeLessThanOrEqual(128)
      expect(importRequestId('u2', 'linear', row)).not.toBe(a)
      expect(importRequestId('u1', 'linear', { ...row, externalId: 'ENG-2' })).not.toBe(a)
    })

    it('falls back to title + due date without a source id', () => {
      const noId = { ...row, externalId: null }
      expect(importRequestId('u1', 'csv', noId)).toBe(importRequestId('u1', 'csv', { ...noId, description: 'edited' }))
      expect(importRequestId('u1', 'csv', noId)).not.toBe(importRequestId('u1', 'csv', { ...noId, title: 'other' }))
    })
  })
})
