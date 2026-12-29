/**
 * Task details from each centre surface, on a desktop, an iPad and a phone (ADEV-982): opening
 * them, completing without opening them, comments, and the board-state chips. The bug it would have
 * caught: closing a comment attachment closing the task.
 */
import { test, expect } from '@playwright/test'
import { freshList, seedTask, postJson, readTask, row, detail, detailSettled } from './utils/v1-seed'
import { gotoWithRetry } from './utils/test-helpers'
import { SURFACES } from './utils/surface-matrix'
import { isBoard, open, seed } from './utils/surface-fixtures'
import boardFixture from '../packages/astrid-rules/fixtures/board.json'

for (const surface of SURFACES) {
  test.describe(`surface: ${surface}`, () => {
    test(`a task opens its details, and a card completes in two taps without opening them (ADEV-982, ADEV-977)`, async ({ page, request }) => {
      const s = await seed(request, surface)
      await open(page, s)

      if (isBoard(surface)) {
        const card = page.locator(`[data-testid$="${s.taskId}"], [data-task-id="${s.taskId}"]`).first()
        await expect(card).toBeVisible()
        // Tap 1: a card's mark ("U" or a face) opens the options sheet and completes nothing.
        await card.getByRole('button', { name: /^(Unassigned|Task options)$/ }).first().click()
        const markDone = page.getByTestId('task-options-complete')
        await expect(markDone).toBeVisible()
        expect((await readTask(request, s.taskId))?.completed).toBe(false)
        // Tap 2: Mark as done completes it, and nothing asks again.
        await markDone.click()
        await expect.poll(async () => (await readTask(request, s.taskId))?.completed).toBe(true)
        await expect(detail(page)).toHaveCount(0)
        return
      }
      await row(page, s.taskTitle).click()
      await expect(detail(page)).toBeVisible()
      await expect(page.getByTestId('task-detail-title')).toBeVisible()
    })
  })
}

test.describe('task details', () => {
  // The app's service worker answers these fetches itself, out of page.route's reach.
  test.use({ serviceWorkers: 'block' })

  test('opening and closing a comment attachment leaves the details open (ADEV-883)', async ({ page, request }) => {
    const s = await seed(request, 'list')
    const comment = await postJson<{ comment: { id: string } }>(request, `/api/v1/tasks/${s.taskId}/comments`, { content: 'Look at this' })
    const file = { id: 'matrix-file', originalName: 'matrix.png', mimeType: 'image/png', fileSize: 70 }
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
    await page.route(`**/api/v1/secure-files/${file.id}?info=true`, route =>
      route.fulfill({ json: { url: png, fileName: file.originalName, mimeType: file.mimeType, fileSize: file.fileSize, expiresIn: 0 } }))
    // Blob storage is not there to upload to, so give the stored comment a file as the server sends
    // one: wherever the app reads the comment from, it gets the attachment.
    const withFile = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(withFile)
      if (value && typeof value === 'object') {
        const node = value as Record<string, unknown>
        const mapped = Object.fromEntries(Object.entries(node).map(([key, child]) => [key, withFile(child)]))
        return node.id === comment.comment.id ? { ...mapped, secureFiles: [file] } : mapped
      }
      return value
    }
    await page.route(/\/api\/v1\/tasks[/?]/, async route => {
      if (route.request().method() !== 'GET') return route.fallback()
      const response = await route.fetch()
      if (!response.headers()['content-type']?.includes('json')) return route.fulfill({ response })
      return route.fulfill({ response, json: withFile(await response.json()) })
    })

    await open(page, s)
    await row(page, s.taskTitle).click()
    await expect(detail(page)).toBeVisible()
    // The comment shows in the thread and in the activity list: either opens the viewer.
    const thumbnail = detail(page).getByAltText(file.originalName).filter({ visible: true }).first()
    // Forced: a one-pixel test picture never settles as "stable", and the click is still a real one.
    await thumbnail.click({ force: true })
    const viewer = page.getByRole('dialog', { name: file.originalName })
    await expect(viewer).toBeVisible()
    // Dismiss it the way a person does: a tap on the backdrop, outside the picture.
    await page.mouse.click(4, 4)
    await expect(viewer).toHaveCount(0)
    await expect(detail(page)).toBeVisible()
  })

  test('a spoken comment lands in the field from a mic inside it, and sends (ADEV-1352)', async ({ page, request }, testInfo) => {
    // A headless browser has no language pack, so the recogniser is a stand-in; the header, the
    // capability, the layout and the comment are the real ones.
    await page.addInitScript(() => {
      class Recognition {
        static available = async () => 'available'
        static install = async () => true
        // No private field: its compiled helper does not travel into the page.
        local = false
        get processLocally() { return this.local }
        set processLocally(value: boolean) { this.local = value }
        onresult: ((event: unknown) => void) | null = null
        onend: (() => void) | null = null
        start() { setTimeout(() => this.onresult?.({ results: [[{ transcript: 'spoken words' }]] }), 50) }
        stop() { this.onend?.() }
        abort() {}
      }
      Object.assign(window, { SpeechRecognition: Recognition })
      Object.defineProperty(navigator, 'userAgentData', { value: { brands: [{ brand: 'Google Chrome' }] } })
    })
    const s = await seed(request, 'list')
    await open(page, s)
    await row(page, s.taskTitle).click()
    await expect(detail(page)).toBeVisible()
    const allowsMic = await page.evaluate(() =>
      (document as unknown as { featurePolicy?: { allowsFeature(name: string): boolean } }).featurePolicy?.allowsFeature('microphone'))
    expect(allowsMic, "the site's Permissions-Policy blocks the microphone").not.toBe(false)

    const composer = page.getByTestId('comment-composer-card')
    const field = composer.getByRole('textbox')
    await field.fill('Typed and')
    const mic = composer.getByRole('button', { name: 'Comment by voice' })
    await expect(mic).toBeVisible()
    await detailSettled(page)
    const [inner, outer] = [(await mic.boundingBox())!, (await field.boundingBox())!]
    expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width + 1)
    expect(Math.abs(inner.y + inner.height / 2 - outer.y - outer.height / 2), 'the mic is centred on a one-line field').toBeLessThanOrEqual(1)
    await page.screenshot({ path: testInfo.outputPath('mic.png') })

    await mic.click()
    await expect(field).toHaveValue('Typed and spoken words')
    await expect(composer.getByRole('button', { name: 'Stop listening' })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('listening.png') })
    await composer.getByRole('button', { name: 'Send' }).click()
    await expect(field).toHaveValue('')
    await expect(mic).toBeVisible()
    await expect.poll(async () => {
      const response = await request.get(`/api/v1/tasks/${s.taskId}/comments`)
      return JSON.stringify(await response.json())
    }).toContain('Typed and spoken words')
  })

  test('your own checkbox completes in one tap, and "U" in two with no dialog (ADEV-977)', async ({ page, request }) => {
    const session = (await (await request.get('/api/auth/session')).json()) as { user: { id: string } }
    const list = await freshList(request, 'Matrix taps')
    const mine = await seedTask(request, [list.id], `Mine ${Date.now()}`, { assigneeId: session.user.id })
    const nobodys = await seedTask(request, [list.id], `Nobodys ${Date.now()}`, { assigneeId: null })
    await gotoWithRetry(page, `/lists/${list.id}`)

    await row(page, mine.title).click()
    await expect(detail(page)).toBeVisible()
    await detail(page).getByRole('checkbox', { name: 'Mark complete' }).first().click()
    await expect.poll(async () => (await readTask(request, mine.id))?.completed).toBe(true)
    await expect(page.getByTestId('task-options-complete')).toHaveCount(0)

    await gotoWithRetry(page, `/lists/${list.id}`)
    await row(page, nobodys.title).click()
    await expect(detail(page)).toBeVisible()
    await detail(page).getByRole('button', { name: 'Unassigned', exact: true }).first().click()
    const markDone = page.getByTestId('task-options-complete')
    await expect(markDone).toBeVisible()
    expect((await readTask(request, nobodys.id))?.completed).toBe(false)
    await markDone.click()
    await expect.poll(async () => (await readTask(request, nobodys.id))?.completed).toBe(true)
  })

  test('a link to a task opens its details, and closing them stays closed (ADEV-1322)', async ({ page, request }, testInfo) => {
    const s = await seed(request, 'list')
    await gotoWithRetry(page, `/lists/${s.listId}?task=${s.taskId}`)
    await expect(detail(page)).toBeVisible()
    await expect(page.getByTestId('task-detail-title')).toBeVisible()
    await testInfo.attach('the linked task', { body: await page.screenshot(), contentType: 'image/png' })
    if (testInfo.project.name !== 'surface-matrix-phone') return
    await page.getByRole('button', { name: 'Back to list' }).click()
    await expect(detail(page)).toHaveCount(0)
    await expect(row(page, s.taskTitle)).toBeVisible()
  })

  test('the board state picker shows the columns core says a board has',async ({ page, request }) => {
    const s = await seed(request, 'project-list')
    await open(page, s)
    await row(page, s.taskTitle).click()
    await expect(detail(page)).toBeVisible()
    const expected = boardFixture.configurations[0].columns.map(column => column.id).filter(id => id !== boardFixture.virtualDoneColumnId)
    const shown = await detail(page).locator('[data-testid^="task-detail-board-state-"]').evaluateAll(
      chips => chips.map(chip => chip.getAttribute('data-testid')!.replace('task-detail-board-state-', '')),
    )
    expect([...shown].sort()).toEqual([...expected].sort())
  })
})
