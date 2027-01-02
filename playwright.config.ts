import { defineConfig, devices } from '@playwright/test'

const authenticatedCriticalEnabled = process.env.PLAYWRIGHT_AUTHENTICATED === '1'

/**
 * Signed-in UI specs (AWTD-1338). Until this list existed every one of them
 * matched no project's `testMatch`, so none had run since the initial release.
 * Mobile specs set their own device with `test.use`; this project supplies the
 * minted session (scripts/create-e2e-auth-state.ts). Every `e2e/*.spec.ts`
 * must be matched by some project — tests/rules/every-e2e-spec-runs.test.ts.
 */
export const AUTHENTICATED_UI_SPECS = [
  'agents-connections-page',
  'personal-agents',
  'messages-own-computer',
  'public-board',
  'task-journeys',
  'decision-cards',
  'repeating-task',
  'agent-journey',
  'shared-first-name-agents',
  'realtime-two-sessions',
  'list-drag-and-subtasks',
  'passkey-sign-in',
  'list-sharing',
  'reminder-snooze',
  'offline-round-trip',
  'offline-permission-rules',
  'offline-catch-up',
  'scroll-close-task-detail',
  'mobile-header-stays-on-task-tap',
  'mobile-shell-never-scrolls',
  'mobile-unified-header-toggle',
  'project-status-board',
  'time-picker',
  'desktop-list-settings',
  'panel-animations',
  'mobile-board-column-centring',
  'mobile-board-swipe',
  'mobile-pull-to-refresh',
  'sidebar-settings',
  'sidebar-alignment',
  'lists',
  'tasks',
  'ipad-landscape-list-editor',
  'ipad-details-height-and-keyboard',
  'details-one-width',
  'chat-astrid-reply',
  'empty-state',
  'shortcodes',
  'task-completion-deleted-list',
  'user-profile',
  'import-tasks',
  'mobile-tradeoff-grid-no-overflow',
  'long-unbroken-strings-wrap',
  'oauth-connect',
  // Left PENDING_E2E_SPECS on 2026-11-20 (ADEV-141): its exit condition was "three green CI runs",
  // which a pending spec can never get, so it sat there for two weeks.
  'accessibility',
]

/**
 * Specs that run in NO project yet, each with why (AWTD-1338, measured
 * 2026-10-22 against a signed-in dev server). This list may only shrink: a spec
 * leaves it by being fixed into a project above, or rewritten/deleted under
 * AWTD-1339. tests/rules/every-e2e-spec-runs.test.ts fails on a spec that is in
 * neither place, and on an entry here that no longer exists or already runs.
 *
 * A spec listed here runs NOWHERE, CI included, so an entry's exit condition must never be
 * "after N green CI runs": that can't happen (ADEV-141). Leave by passing locally signed in
 * (PLAYWRIGHT_AUTHENTICATED=1) or by joining a project, so the PR's own CI is the first run.
 */
export const PENDING_E2E_SPECS: Record<string, string> = {}
/** Every `e2e/surface-*.spec.ts` is a surface suite, so a new one runs on each device below by its name. */
export const SURFACE_SUITES = /(^|\/)surface-[\w-]+\.spec\.ts$/
/** The devices the surface suites run on, one project (and one sign-in) each. */
export const SURFACE_MATRIX_DEVICES = [
  ['surface-matrix-desktop', 'Desktop Chrome'],
  ['surface-matrix-ipad', 'iPad Pro 11 landscape'],
  ['surface-matrix-phone', 'Pixel 5'],
] as const
const specPattern = (names: string[]) => new RegExp(`(^|/)(${names.join('|')})\\.spec\\.ts$`)

/**
 * Read environment variables from file.
 * https://github.com/motdotla/dotenv
 */
// require('dotenv').config();

/**
 * See https://playwright.dev/docs/test-configuration.
 */
export default defineConfig({
  testDir: './e2e',
  /* Global setup runs once before all tests to warm up the server */
  // A path relative to this file, which Playwright resolves itself — a bare
  // require.resolve also had to work wherever the config is imported, and the
  // every-e2e-spec-runs rule imports it under vitest (AWTD-1338).
  globalSetup: './e2e/global-setup',
  /* Run tests in files in parallel */
  fullyParallel: true,
  /* Fail the build on CI if you accidentally left test.only in the source code. */
  forbidOnly: !!process.env.CI,
  /* One retry. A test that needs it is reported flaky and fails the job (ADEV-298,
     scripts/check-playwright-flaky.ts), so retries no longer hide races. */
  retries: 1,
  /* Limit workers to reduce server contention during parallel browser tests */
  workers: process.env.CI ? 1 : 3,
  /* Reporter to use. See https://playwright.dev/docs/test-reporters */
  reporter: [
    // open: 'never' so chained scripts (predeploy:full) aren't blocked by an
    // auto-launched report browser when a flake happens
    ['html', { open: 'never' }],
    ['list'],
    process.env.CI ? ['github'] : ['list'],
    ...(process.env.CI ? [['json', { outputFile: 'test-results/report.json' }] as const] : []),
  ],
  /* Shared settings for all the projects below. See https://playwright.dev/docs/api/class-testoptions. */
  use: {
    /* Base URL to use in actions like `await page.goto('/')`. */
    baseURL: process.env.PLAYWRIGHT_TEST_BASE_URL || 'http://localhost:3000',

    /* Collect trace when retrying the failed test. See https://playwright.dev/docs/trace-viewer */
    trace: 'on-first-retry',

    /* Screenshot on failure */
    screenshot: 'only-on-failure',

    /* Video on failure */
    video: 'retain-on-failure',
  },

  /* Configure projects for major browsers */
  projects: [
    // Unauthenticated tests (auth flows, public pages, locale navigation,
    // the layout-regression matrix where the device's natural width produces a
    // computer-3-column layout, and hover behaviour — which only exists on a
    // pointer device, so it lives here and not in the mobile projects).
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      testMatch: /(auth|locale-navigation|layout-regression|document-pages-scroll|hover-theme-variants|start-here|tradeoff-grid-even)\.spec\.ts/,
    },

    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
      testMatch: /(auth|locale-navigation)\.spec\.ts/,
    },

    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
      testMatch: /(auth|locale-navigation)\.spec\.ts/,
    },

    // Mobile tests (unauthenticated). Pixel 5 / iPhone 12 viewports are both
    // < 910px so they land in mobile-1-column.
    {
      name: 'Mobile Chrome',
      use: { ...devices['Pixel 5'] },
      testMatch: /(auth|locale-navigation|layout-regression|mobile-keyboard-no-list-shift|mobile-details-slide|document-pages-scroll|tradeoff-grid-even)\.spec\.ts/,
    },
    {
      name: 'Mobile Safari',
      use: { ...devices['iPhone 12'] },
      testMatch: /(auth|locale-navigation)\.spec\.ts/,
    },

    ...(authenticatedCriticalEnabled ? [{
      name: 'authenticated-critical',
      use: {
        ...devices['Desktop Chrome'],
        storageState: '.auth/user.json',
      },
      testMatch: /(authenticated-critical-paths|start-here-authenticated)\.spec\.ts/,
    }, {
      name: 'authenticated-ui',
      use: {
        ...devices['Desktop Chrome'],
        storageState: '.auth/user.json',
      },
      testMatch: specPattern(AUTHENTICATED_UI_SPECS),
    },
    // The surface suites, three devices (ADEV-982, ADEV-1466): the surfaces that refactors keep breaking, on a tablet
    // and a phone, where every other signed-in spec above runs on Desktop Chrome only.
    ...SURFACE_MATRIX_DEVICES.map(([name, device]) => ({
      name,
      // Chromium throughout (the runner installs only that): the iPad's viewport, touch and user
      // agent are what the layout reads, not its engine.
      use: { ...devices[device], defaultBrowserType: 'chromium' as const, storageState: '.auth/user.json' },
      testMatch: SURFACE_SUITES,
    }))] : []),

    // Layout-regression matrix: each project below pins a viewport that
    // exercises one of the layouts defined in lib/layout-detection.ts.
    // computer-3-column is covered by the chromium project above.
    {
      name: 'computer-1-column',
      use: { ...devices['Desktop Chrome'], viewport: { width: 700, height: 900 } },
      testMatch: /layout-regression\.spec\.ts/,
    },
    {
      name: 'computer-2-column',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1000, height: 900 } },
      testMatch: /layout-regression\.spec\.ts/,
    },
    {
      name: 'tablet-2-column',
      // iPad Mini portrait (768x1024) — iPad UA + width < 1100 →
      // tablet-2-column (after the iPad-before-mobile fix in
      // lib/layout-detection.ts).
      use: { ...devices['iPad Mini'] },
      testMatch: /layout-regression\.spec\.ts/,
    },
    {
      name: 'tablet-3-column',
      // iPad Pro 11 landscape (1194x834) — iPad UA + width ≥ 1100 →
      // tablet-3-column.
      use: { ...devices['iPad Pro 11 landscape'] },
      testMatch: /layout-regression\.spec\.ts/,
    },

    /* Test against branded browsers. */
    // {
    //   name: 'Microsoft Edge',
    //   use: { ...devices['Desktop Edge'], channel: 'msedge' },
    // },
    // {
    //   name: 'Google Chrome',
    //   use: { ...devices['Desktop Chrome'], channel: 'chrome' },
    // },
  ],

  /* Run your local dev server before starting the tests */
  webServer: {
    command: process.env.CI ? 'npx next start' : 'npm run dev',
    url: 'http://localhost:3000',
    reuseExistingServer: !process.env.CI,
    stdout: 'ignore',
    stderr: 'pipe',
  },
})
