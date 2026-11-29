"use client"

/**
 * The project's agent policy on the project settings screen (ADEV-430). The Agents section holds
 * routing, the nine per-action settings and who questions go to; "How ideas are judged" (the
 * trade-off policy) sits beside the goals. Both are the list settings' project scope, moved: the
 * same controls, the same API, the same resolution (list overrides project overrides default).
 *
 * The policy API is reached through a list of the project, so a project with no list yet has
 * nothing to show here until it gets one.
 */
import dynamic from "next/dynamic"
import { useTranslations } from "@/lib/i18n/client"
import { projectPolicyList } from "@/hooks/use-user-lists"
import type { TaskList } from "@/types/task"

// Loaded only when the screen opens, like list settings loads it (npm run check:bundle).
const OrchestrationPolicySection = dynamic(() => import("@/components/list-admin/OrchestrationPolicySection"), { ssr: false })

interface ProjectPolicySectionProps {
  projectId: string
  lists: TaskList[] | null
  part: "agents" | "tradeoff"
}

export function ProjectPolicySection({ projectId, lists, part }: ProjectPolicySectionProps) {
  const { t } = useTranslations()
  const list = projectPolicyList(lists, projectId)

  if (!list) {
    return lists ? <p className="text-xs theme-text-muted">{t("projectMode.policyNeedsList")}</p> : null
  }
  return (
    <div className="space-y-2">
      {part === "agents" && <p className="text-xs theme-text-muted">{t("orchestrationPolicy.help")}</p>}
      <OrchestrationPolicySection list={list} scopes={["project"]} parts={[part]} />
    </div>
  )
}
