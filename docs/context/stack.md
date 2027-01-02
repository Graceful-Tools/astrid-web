# Technology Stack

## Runtime & Framework
- **Runtime**: Node.js 24 — declared once in `.nvmrc` and `engines.node`; CI and Vercel both read it
- **Framework**: Next.js 16.5.3 (App Router)
- **Language**: TypeScript 7.1.2 is what `tsc` runs (`@typescript/native`). `import 'typescript'` is still the 6 API (`@typescript/typescript6`), because typescript-eslint does not accept 7 there yet. Go back to one plain `typescript` when it does (ADEV-517)
- **Package Manager**: npm
- **React**: React 19.3.1

## Database & Storage
- **Database**: PostgreSQL (Neon serverless)
- **ORM**: Prisma 7.10.1 (CLI connection in `prisma.config.ts`)
- **Client**: @prisma/client 7.10.1, through `@prisma/adapter-pg` (`lib/prisma-adapter.ts`)
- **Prisma 8, being moved to**: `@prisma/orm-postgres` (`lib/prisma8.ts`), on the same connection pool. `npm run db:generate` also builds its contract (`scripts/emit-prisma8-contract.mts`), which is not committed; rerun it after a schema change (ADEV-1720). `arktype` is a direct dependency only to set its `jitless` option, which shortens Prisma 8's start; keep it at the version Prisma 8 uses
- **Caching**: Redis (Upstash) - serverless REST API
- **File Storage**: Vercel Blob
- **Offline Storage**: IndexedDB via Dexie 4.4.7

## Authentication & Security
- **Provider**: NextAuth.js
- **Strategies**: Google OAuth + WebAuthn passkeys; Apple Sign-In on iOS
- **Adapter**: @next-auth/prisma-adapter
- **Encryption**: Node.js crypto (AES-256-GCM for AI credentials; legacy AES-256-CBC rows still readable)
- **Rate Limiting**: Custom implementation with IP/user tracking

## Testing Stack
- **Unit Tests**: Vitest 5.1.2
- **E2E Tests**: Playwright 1.66.1
- **Test Environment**: jsdom 31.3.0
- **Test Utilities**: React Testing Library 16.3.3

## UI & Styling
- **Styling**: Tailwind CSS 4.3.5
- **Components**: Radix UI primitives (Shadcn/ui)
- **Icons**: Lucide React 1.96.0 (brand glyphs in `components/ui/brand-icons.tsx` — v1 dropped them)
- **Forms**: Zod 4.6.6 for validation (no form library)

## Build & Development
- **Bundler**: Next.js built-in (Turbopack in dev)
- **ESLint**: ESLint 10.17.0
- **TypeScript**: Strict mode
- **PostCSS**: `@tailwindcss/postcss`, then `lib/design/tailwind-v3-sibling-spacing.mjs` (keeps v3's `space-*`/`divide-*` rule)

## AI & Automation
- **OpenAI**: Chat Completions API, called with fetch (no SDK)
- **Anthropic**: Claude API (Sonnet, Opus)
- **Google**: Gemini API
- **GitHub Copilot**: Official `@github/copilot-sdk` with per-user GitHub OAuth
- **MCP**: Model Context Protocol for external tools
- **GitHub Integration**: Octokit for repository access

## Email & Notifications
- **Outbound Email**: Resend 6.51.2
- **Inbound Email**: Cloudflare Email Workers / Mailgun / Resend webhooks
- **Email Parsing**: TurndownService (HTML to Markdown)
- **Push Notifications**: web-push 4.0.0 (VAPID-based)

## Real-Time & Background Jobs
- **SSE**: Server-Sent Events for real-time updates
- **WebSockets**: Not used (SSE preferred for simplicity)
- **Cron Jobs**: Vercel Cron (every minute)
- **Background Processing**: Offline sync queue in IndexedDB

## Hosting & Infrastructure
- **Platform**: Vercel (serverless)
- **Database**: Neon (serverless PostgreSQL)
- **Redis**: Upstash (serverless Redis)
- **File Storage**: Vercel Blob
- **CDN**: Vercel Edge Network
- **SSL**: Automatic HTTPS via Vercel
