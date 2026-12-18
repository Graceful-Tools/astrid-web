/**
 * The task verbs' analytics events, out of services/task.service.ts (ADEV-936).
 *
 * They live with the shared verbs rather than at each surface so the MCP creators and editors are
 * counted too: they were invisible in TASK_CREATED, TASK_EDITED and TASK_COMPLETED before. A
 * surface that has the request passes the whole client (`analyticsFromRequest`), so the event
 * carries the build; otherwise the platform alone; with neither, it is API traffic.
 */

import {
  trackAnalyticsEvent,
  AnalyticsEventType,
  AnalyticsPlatform,
  type AnalyticsClient,
  type AnalyticsPlatformValue,
} from '@/lib/analytics-events'
import { runAfterResponse } from '@/lib/background'
import { createLogger } from '@/lib/logger'

const log = createLogger('task-analytics')

export interface TaskAnalyticsSource {
  platform?: AnalyticsPlatformValue
  analyticsClient?: AnalyticsClient
}

function sourceOf({ platform, analyticsClient }: TaskAnalyticsSource): AnalyticsClient | AnalyticsPlatformValue {
  return analyticsClient ?? platform ?? AnalyticsPlatform.API_OTHER
}

/** Best-effort: a failed insert is logged, never the caller's failure. */
export async function trackTaskCreated(actorId: string, taskId: string, source: TaskAnalyticsSource): Promise<void> {
  try {
    await trackAnalyticsEvent(actorId, AnalyticsEventType.TASK_CREATED, sourceOf(source), { taskId })
  } catch (err) {
    log.error({ err }, 'Failed to track task creation analytics')
  }
}

/**
 * TASK_EDITED, and TASK_COMPLETED first when the write completed it. After the response
 * (AWTD-1462): one or two inserts nobody reads on the request's clock. Best-effort as always, so
 * after() rather than a durable job, which would cost the very insert it saves.
 */
export function trackTaskUpdated(
  actorId: string,
  taskId: string,
  completed: boolean,
  source: TaskAnalyticsSource,
): void {
  const from = sourceOf(source)
  runAfterResponse('task-update-analytics', async () => {
    if (completed) {
      await trackAnalyticsEvent(actorId, AnalyticsEventType.TASK_COMPLETED, from, { taskId })
    }
    await trackAnalyticsEvent(actorId, AnalyticsEventType.TASK_EDITED, from, { taskId })
  })
}
