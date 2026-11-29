import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { useTranslations } from "@/lib/i18n/client"
import { useUnconnectedAgentTaskCounts } from "@/hooks/use-unconnected-agent-task-counts"
import type { Task } from "@/types/task"

/**
 * The assignee's avatar and name. An agent whose connection was revoked keeps
 * its tasks, and says so here instead of silently never picking them up (ADEV-419).
 */
export function TaskAssigneeLabel({ task }: { task: Task }) {
  const { t } = useTranslations()
  const assignee = task.assignee
  const counts = useUnconnectedAgentTaskCounts(assignee?.isAIAgent === true && !task.completed)
  if (!assignee) return null
  const notConnected = assignee.isAIAgent === true && !task.completed && (counts[assignee.email ?? ""] ?? 0) > 0
  return (
    <>
      <Avatar className="w-6 h-6">
        <AvatarImage src={assignee.image || "/placeholder.svg"} />
        <AvatarFallback>{assignee.name?.charAt(0) || assignee.email?.charAt(0)}</AvatarFallback>
      </Avatar>
      <span className="text-brand">{assignee.name || assignee.email}</span>
      {notConnected && (
        <span className="text-xs text-warning" data-testid="task-assignee-not-connected">
          {t("settingsPages.aiAgents.hub.assigneeNotConnected")}
        </span>
      )}
    </>
  )
}
