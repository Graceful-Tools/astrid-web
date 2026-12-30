import { defineConfig, mergeConfig } from 'vitest/config'
import { sharedTestConfig } from './vitest.shared'

/**
 * The risk surface, held to its own coverage floor.
 *
 * The alias, setup file, worker cap and timeouts come from vitest.shared.ts
 * (task f5022e72) — they were a third hand-maintained copy, and this is the
 * config you least want quietly diverging from the one that gates the suite.
 *
 * The include list below stays hand-maintained on purpose: it is the DEFINITION
 * of the risk surface, not an artefact. What it must not do is rot silently, so
 * tests/rules/risk-config-paths-exist.test.ts fails when a path in it stops
 * matching a file — the failure mode the filing describes, where renaming a
 * test drops it out of the gate instead of breaking it.
 */
export default mergeConfig(
  sharedTestConfig,
  defineConfig({
  test: {
    environment: 'jsdom',
    include: [
      'tests/lib/api-auth-wrapper.test.ts',
      // The middleware ITSELF, not just the wrapper around it. api-auth-wrapper
      // mocks this module out entirely, so its green tests said nothing about
      // the checks — which is how requireTaskAccess sat at 16% inside a gate
      // reporting 68% (AWTD-866).
      'tests/lib/api-auth-middleware.test.ts',
      'tests/lib/list-permissions.test.ts',
      // AWTD-1061: the core now decides list permissions on the server — risk surface by definition.
      'tests/lib/core-rules-list-permissions.test.ts',
      'tests/lib/core-rules-permissions-parity.test.ts',
      // AWTD-1064: rendered markdown is HTML from user text. The sanitiser contract (allowlist,
      // xss-* cases) and the no-DOM floor are risk surface by definition.
      'tests/lib/core-rules-markdown-parity.test.ts',
      'tests/lib/markdown-follow-ios.test.ts',
      'tests/lib/markdown-server-fallback.test.ts',
      // Saved-filter membership is part of the list-permissions risk surface.
      // AWTD-927 added 49 lines to lib/list-permissions.ts and put their tests
      // here, outside this list — so the new functions counted against the
      // threshold while nothing in the gate exercised them, and main went red
      // for two days at 68.18% against a 69% floor (task fe1b35c8). Same shape
      // as the offline-retry-backoff entry below.
      'tests/lib/saved-filter-membership.test.ts',
      // ADEV-1503: who may edit a task, asked with the projects the browser has loaded.
      'tests/lib/task-edit-access-adev-1503.test.ts',
      'tests/lib/task-read-access.test.ts',
      'tests/lib/api-offline-queue-v1-urls.test.ts',
      'tests/lib/offline-sync.test.ts',
      // The replay backoff is part of the offline risk surface: without this the
      // new paths in lib/offline-sync.ts counted against the coverage threshold
      // while the tests that exercise them sat outside this hand-maintained
      // list (task b8b21855; the list itself is task f5022e72).
      'tests/lib/offline-retry-backoff.test.ts',
      'tests/lib/sse-manager.test.ts',
      'tests/lib/upload-validation.test.ts',
      'tests/lib/list-invite.test.ts',
      'tests/lib/assistant-prompt-trust.test.ts',
      'tests/lib/api-agent-auth-wrapper.test.ts',
      'tests/api/legacy-v1-risk-parity.test.ts',
      'tests/api/v1-lists-invitations.test.ts',
      'tests/api/v1-secure-files-methods.test.ts',
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: [
        'lib/api-auth-wrapper.ts',
        'lib/list-permissions.ts',
        'lib/core-rules/list-permissions-core.ts',
        'lib/markdown.ts',
        // Was 'lib/task-read-access.ts', which does not exist and has not for
        // as long as this list has said so. requireTaskAccess and
        // requireTaskReadAccess live in api-auth-middleware, so the risk gate
        // was holding a missing file to a threshold — met trivially — while the
        // module actually carrying those checks went unmeasured. Found by
        // tests/rules/risk-config-paths-exist.test.ts on its first run.
        'lib/api-auth-middleware.ts',
        'lib/offline-sync.ts',
      'lib/offline-retry-schedule.ts',
        'lib/sse-manager.ts',
        'lib/upload-validation.ts',
        'lib/list-invite.ts',
        'lib/ai/prompt-trust.ts',
        'lib/api-agent-auth-wrapper.ts',
      ],
      /**
       * Raised 62/50/64/62 → 69/60/69/70 on 2026-09-09 (AWTD-866), and this time
       * the number went UP because the coverage did.
       *
       * The previous entry explains why it had gone DOWN: the include list named
       * `lib/task-read-access.ts`, which does not exist, and vitest treats an
       * include matching nothing as nothing — so the old 68% was computed over
       * nine files while `lib/api-auth-middleware.ts`, the module that actually
       * holds requireTaskAccess and requireTaskReadAccess, sat outside the gate
       * at 16.4%. AWTD-811 put it in and pinned the honest figure.
       *
       * It is now at 100% statements / 98.5% branches, which is what lifts the
       * ten-file surface past where the fiction used to sit.
       *
       * These are set a fraction BELOW the measured figures on purpose. Two runs
       * of the identical tree reported 69.56/60.11/70.37/70.36 and
       * 69.71/60.30/69.44/70.68 — v8 coverage is not bit-identical between runs,
       * and functions moved almost a whole point. A threshold pinned to the exact
       * observed number is a gate that fails on a green tree, and a gate that
       * cries wolf gets raised rather than investigated.
       */
      thresholds: {
        branches: 60,
        functions: 69,
        lines: 70,
        statements: 69,
      },
    },
  },
  })
)
