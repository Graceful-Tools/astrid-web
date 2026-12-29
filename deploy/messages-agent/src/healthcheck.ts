/**
 * Healthy means that the app let the service check in within the last minute. So a suspended
 * service, and one that cannot reach the app, both read as unhealthy.
 */

import { lastCheckIn } from './heartbeat.ts'

process.exit(Date.now() - lastCheckIn() < 60_000 ? 0 : 1)
