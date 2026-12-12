/**
 * ADEV-840 / ADEV-843 — a switch's thumb is white in every theme, as on iOS.
 *
 * The Thumb was `bg-background`: shadcn's page colour, which is the dark page in Dark, so the
 * thumb went dark on the accent track there. astrid-core added `control-thumb` (#FFFFFF in every
 * theme, enforced by the generator; register DS42). The web reads it through the theme layer
 * (`bg-control-thumb`), never a typed white.
 */
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { Switch } from '@/components/ui/switch'
import { semanticColors, THEME_VOCABULARY } from '@/lib/design/tailwind-theme'

function thumbClasses(): string[] {
  const html = renderToStaticMarkup(<Switch checked onCheckedChange={() => {}} />)
  const spans = [...html.matchAll(/<span[^>]*class="([^"]*)"/g)].map((m) => m[1])
  const thumb = spans.find((c) => c.includes('rounded-full'))
  expect(thumb, 'the Thumb renders').toBeTruthy()
  return thumb!.split(/\s+/)
}

describe('switch thumb (ADEV-840)', () => {
  it('reads control-thumb, not the page background', () => {
    const classes = thumbClasses()
    expect(classes).not.toContain('bg-background')
    expect(classes).toContain('bg-control-thumb')
  })

  it('control-thumb is the astrid-core token, exposed as a theme colour', () => {
    expect(semanticColors['control-thumb']).toContain('--astrid-control-thumb')
    expect(THEME_VOCABULARY).toContain('bg-control-thumb')
  })

  it('the vendored token is white in every theme', () => {
    const css = readFileSync(path.join(process.cwd(), 'packages/astrid-design/astrid-tokens.css'), 'utf8')
    const values = [...css.matchAll(/--astrid-control-thumb:\s*([^;]+);/g)].map((m) => m[1].trim())
    expect(values.length).toBeGreaterThanOrEqual(3)
    expect(new Set(values)).toEqual(new Set(['255, 255, 255']))
  })
})
