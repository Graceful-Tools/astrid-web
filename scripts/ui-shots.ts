#!/usr/bin/env tsx
/**
 * ui:shots — look at a visible change, and show the task what you saw (ADEV-983).
 *
 * Usage: npm run ui:shots -- <route>... [--task <id>] [--caption "..."] [--sidebar open|collapsed|both]
 *
 * Signs in with the e2e auth state (`npm run playwright:setup:ci-auth`) against a local
 * production build (`npm run build:next`; this starts `next start` when nothing answers on
 * --base-url), takes each route at phone, iPad and desktop widths with the sidebar open and
 * collapsed, writes PNGs to --out, and with --task attaches them through
 * scripts/upload-task-attachment.ts. Predeploy opens no browser; this is the step that does.
 */
import { spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { chromium, type Browser } from '@playwright/test'
import { startNextServer, stopServer } from './lib/next-server'
import { SHOT_WIDTHS, SIDEBAR_COLLAPSED_KEY, parseUiShotsArgs, planShots } from './lib/ui-shots'

async function answers(url: string): Promise<boolean> {
  try {
    await fetch(url, { redirect: 'manual' })
    return true
  } catch {
    return false
  }
}

async function ensureServer(baseUrl: string): Promise<ChildProcess | null> {
  if (await answers(baseUrl)) return null
  const url = new URL(baseUrl)
  if (!['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error(`${baseUrl} does not answer`)
  if (!existsSync('.next/BUILD_ID')) throw new Error('No production build: run `npm run build:next` first')
  const server = startNextServer(url.port || '3000')
  for (let i = 0; i < 60; i++) {
    if (await answers(baseUrl)) return server
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  await stopServer(server)
  throw new Error(`next start did not answer on ${baseUrl} within 60s`)
}

async function main() {
  const args = parseUiShotsArgs(process.argv.slice(2))
  const storageState = path.resolve('.auth/user.json')
  if (!existsSync(storageState)) throw new Error('No .auth/user.json: run `npm run playwright:setup:ci-auth` first')
  mkdirSync(args.outDir, { recursive: true })

  const server = await ensureServer(args.baseUrl)
  const files: string[] = []
  let browser: Browser | null = null
  try {
    browser = await chromium.launch()
    for (const shot of planShots(args)) {
      const context = await browser.newContext({
        storageState,
        viewport: SHOT_WIDTHS[shot.width],
        hasTouch: shot.width !== 'desktop',
        isMobile: shot.width === 'phone',
      })
      await context.addInitScript(
        ([key, collapsed]) => window.localStorage.setItem(key, collapsed),
        [SIDEBAR_COLLAPSED_KEY, shot.sidebar === 'collapsed' ? '1' : '0'] as const,
      )
      const page = await context.newPage()
      // The app holds an SSE connection open, so "networkidle" never arrives.
      await page.goto(`${args.baseUrl}${shot.route}`, { waitUntil: 'load' })
      await page.waitForTimeout(1500)
      const file = path.join(args.outDir, shot.file)
      await page.screenshot({ path: file })
      files.push(file)
      console.log(`📸 ${shot.route} · ${shot.width} · sidebar ${shot.sidebar} → ${file}`)
      await context.close()
    }
  } finally {
    await browser?.close()
    await stopServer(server)
  }

  if (!args.task) {
    console.log('\nNo --task: shots kept locally. Re-run with --task <id> to attach them.')
    return
  }
  const caption = args.caption ?? `ui:shots ${args.routes.join(' ')}`
  const upload = spawnSync(
    'npx',
    ['tsx', 'scripts/upload-task-attachment.ts', args.task, ...files, '--caption', caption, '--agent', args.mailbox],
    { stdio: 'inherit' },
  )
  if (upload.status !== 0) process.exit(upload.status ?? 1)
}

main().catch(error => {
  console.error(`❌ ${error instanceof Error ? error.message : error}`)
  process.exit(1)
})
