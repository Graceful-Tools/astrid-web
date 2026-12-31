"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { PriorityPicker } from "@/components/ui/priority-picker"
import { TimePicker } from "@/components/ui/time-picker"
import { X } from "lucide-react"
import { getAllListMembers } from "@/lib/list-member-utils"
import { apiGet } from "@/lib/api"
import { assignableUsersUrl, isAssignable, type AssignableUser } from "@/lib/assignable-users"
import { agentRefusalText } from "@/lib/custom-agents/agent-copy"
import { useTranslations } from "@/lib/i18n/client"
import { useSharedEditingSession } from "@/hooks/use-editing-session"
import type { TaskList, User } from "@/types/task"

interface DefaultTaskSettingsSectionProps {
  list: TaskList
  canEditSettings: boolean
  onUpdate: (list: TaskList) => void
}

/**
 * Default task settings for a list's admin panel: Priority, Assignee,
 * When, Repeating, and When Time — the defaults applied to new tasks
 * created in the list. Extracted from list-admin-settings.tsx (Stage 13);
 * owns the temp/editing draft state and the list-change sync effect.
 */
export function DefaultTaskSettingsSection({
  list,
  canEditSettings,
  onUpdate,
}: DefaultTaskSettingsSectionProps) {
  const { t } = useTranslations()
  // Pickers: they commit on selection, so per contract §6 they register no
  // hand-off commit — for them, closing IS the whole story (task 7b60c7c5).
  const session = useSharedEditingSession()
  const assigneeEditor = `list-default-assignee:${list.id}`
  const dueDateEditor = `list-default-due:${list.id}`
  const repeatingEditor = `list-default-repeating:${list.id}`
  const editingDefaultAssignee = session.isEditing(assigneeEditor)
  const editingDefaultDueDate = session.isEditing(dueDateEditor)
  const editingDefaultRepeating = session.isEditing(repeatingEditor)

  const [tempDefaultAssignee, setTempDefaultAssignee] = useState<User | undefined>(list.defaultAssignee)
  const [tempDefaultAssigneeType, setTempDefaultAssigneeType] = useState(() => {
    if (!list.defaultAssigneeId) return "task_creator"
    if (list.defaultAssigneeId === "unassigned") return "unassigned"
    return list.defaultAssigneeId // Use the actual user ID for specific members
  })
  const [tempDefaultDueDate, setTempDefaultDueDate] = useState<TaskList["defaultDueDate"]>(list.defaultDueDate || "none")
  const [tempDefaultRepeating, setTempDefaultRepeating] = useState<TaskList["defaultRepeating"]>(list.defaultRepeating || "never")
  const [tempDefaultPriority, setTempDefaultPriority] = useState(list.defaultPriority || 0)
  const [, setTempDefaultIsPrivate] = useState(list.defaultIsPrivate ?? true)
  const [tempDefaultDueTime, setTempDefaultDueTime] = useState<string | null>(list.defaultDueTime || null)

  // Somebody else's agent cannot be the default unless its owner opened it to the list (ADEV-1381).
  // Asked for when the choice opens, so it is greyed with the reason instead of refused on save.
  const [refusals, setRefusals] = useState<Record<string, string>>({})
  // The agents the search offers this viewer: one they turned Off is not among them (ADEV-1468).
  const [offeredAgentIds, setOfferedAgentIds] = useState<ReadonlySet<string>>(new Set())
  const tRef = useRef(t)
  useEffect(() => { tRef.current = t })
  useEffect(() => {
    if (!editingDefaultAssignee) return
    let current = true
    apiGet(assignableUsersUrl({ listIds: [list.id] }))
      .then(response => response.json())
      .then((data: { users?: AssignableUser[] }) => {
        const refused = (data.users ?? []).flatMap(user => {
          const reason = user.agent && !isAssignable(user) ? agentRefusalText(tRef.current, user.agent) : null
          return reason ? [[user.id, reason]] : []
        })
        if (!current) return
        setRefusals(Object.fromEntries(refused))
        setOfferedAgentIds(new Set((data.users ?? []).filter(user => user.isAIAgent).map(user => user.id)))
      })
      .catch(() => {}) // The server still refuses it.
    return () => {
      current = false
    }
  }, [editingDefaultAssignee, list.id])

  // Update temporary state when list changes
  useEffect(() => {
    setTempDefaultAssignee(list.defaultAssignee)
    setTempDefaultAssigneeType(() => {
      if (!list.defaultAssigneeId) return "task_creator"
      if (list.defaultAssigneeId === "unassigned") return "unassigned"
      return list.defaultAssigneeId // Use the actual user ID
    })
    setTempDefaultDueDate(list.defaultDueDate || "none")
    setTempDefaultRepeating(list.defaultRepeating || "never")
    setTempDefaultPriority(list.defaultPriority || 0)
    setTempDefaultIsPrivate(list.defaultIsPrivate ?? true)
    setTempDefaultDueTime(list.defaultDueTime || null)
  }, [
    list.id,
    list.defaultAssignee,
    list.defaultAssigneeId,
    list.defaultDueDate,
    list.defaultRepeating,
    list.defaultPriority,
    list.defaultIsPrivate,
    list.defaultDueTime
  ])

  // Check if current default assignee is still a member
  const isCurrentDefaultAssigneeMember = useCallback(() => {
    if (!list.defaultAssignee) return false
    const allMembers = getAllListMembers(list)
    return allMembers.some(member => member.id === list.defaultAssignee!.id)
  }, [list])

  // Check if default assignee is still a member and fallback if not
  useEffect(() => {
    if (list.defaultAssignee && list.defaultAssigneeId &&
        list.defaultAssigneeId !== "unassigned" &&
        !isCurrentDefaultAssigneeMember()) {
      // Default assignee is no longer a member, fallback to unassigned
      onUpdate({
        ...list,
        defaultAssignee: undefined,
        defaultAssigneeId: "unassigned"
      })
    }
  }, [list, onUpdate, isCurrentDefaultAssigneeMember])

  // Helper function to get the current default assignee type
  const getDefaultAssigneeType = () => {
    if (!list.defaultAssigneeId) return "task_creator"
    if (list.defaultAssigneeId === "unassigned") return "unassigned"
    return list.defaultAssigneeId // Return the actual user ID
  }

  // Handler for default assignee type change - now with auto-save
  const handleDefaultAssigneeTypeChange = (type: string) => {
    setTempDefaultAssigneeType(type)

    let assigneeId: string | null = null
    let assignee: User | undefined = undefined

    if (type === "task_creator") {
      assigneeId = null // null means task creator
      setTempDefaultAssignee(undefined)
    } else if (type === "unassigned") {
      assigneeId = "unassigned" // special value for unassigned
      setTempDefaultAssignee(undefined)
    } else {
      // For specific user ID, find the user in current members
      const currentMembers = getDefaultAssigneeOptions()
      const selectedUser = currentMembers.find(member => member.id === type)
      assigneeId = type
      assignee = selectedUser
      setTempDefaultAssignee(selectedUser)
    }

    // Auto-save immediately
    onUpdate({
      ...list,
      defaultAssignee: assignee,
      defaultAssigneeId: assigneeId
    })

    // Close the editor
    session.endEditing(assigneeEditor)
  }

  // Get all users who can be assigned to tasks (anyone who has access to this list)
  const getDefaultAssigneeOptions = () => {
    const agentIds = new Set(list.listMembers?.filter(member => member.user?.isAIAgent).map(member => member.userId))
    // The current default stays listed, or the menu would show nothing chosen.
    const allMembers = getAllListMembers(list).filter(member =>
      !agentIds.has(member.id) || offeredAgentIds.has(member.id) || member.id === list.defaultAssigneeId)

    // Convert ListMemberDefinition to User format for the dropdown
    return allMembers.map(member => ({
      id: member.id,
      name: member.name,
      email: member.email,
      image: member.image,
      createdAt: new Date(), // Required by User type
      updatedAt: new Date(), // Required by User type
      emailVerified: null,
      isActive: true,
      pendingEmail: null,
      emailVerificationToken: null,
      emailTokenExpiresAt: null,
      password: null
    } as User))
  }

  // Helper function to get the display content for default assignee
  const getDefaultAssigneeDisplay = () => {
    const assigneeType = getDefaultAssigneeType()

    if (assigneeType === "task_creator") {
      return <span className="text-brand">{t("listSettings.admin.taskCreator")}</span>
    } else if (assigneeType === "unassigned") {
      return <span className="text-brand">{t("tasks.unassigned")}</span>
    } else if (assigneeType !== "task_creator" && assigneeType !== "unassigned") {
      // This is a specific user ID
      if (list.defaultAssignee) {
        return (
          <>
            <Avatar className="w-5 h-5">
              <AvatarImage src={list.defaultAssignee.image || "/placeholder.svg"} />
              <AvatarFallback className="text-xs">{list.defaultAssignee.name?.charAt(0) || list.defaultAssignee.email?.charAt(0)}</AvatarFallback>
            </Avatar>
            <span className="text-brand">{list.defaultAssignee.name || list.defaultAssignee.email || t("tasks.commentsSection.unknownUser")}</span>
          </>
        )
      } else {
        // Find the user in current members
        const currentMembers = getDefaultAssigneeOptions()
        const assignedUser = currentMembers.find((member: User) => member.id === assigneeType)
        if (assignedUser) {
          return (
            <>
              <Avatar className="w-5 h-5">
                <AvatarImage src={assignedUser.image || "/placeholder.svg"} />
                <AvatarFallback className="text-xs">{assignedUser.name?.charAt(0) || assignedUser.email?.charAt(0)}</AvatarFallback>
              </Avatar>
              <span className="text-brand">{assignedUser.name || assignedUser.email}</span>
            </>
          )
        } else {
          return <span className="text-danger">{t("listSettings.admin.memberNotFound")}</span>
        }
      }
    } else {
      return <span className="text-brand italic">{t("listSettings.admin.clickToSet")}</span>
    }
  }

  const handleSaveDefaultDueDate = (dueDate: TaskList["defaultDueDate"]) => {
    // If setting to "none", also reset repeating to "never"
    const updates: Partial<TaskList> = {
      defaultDueDate: dueDate,
      defaultRepeating: dueDate === "none" ? "never" : list.defaultRepeating || "never"
    }
    onUpdate({ ...list, ...updates })
    setTempDefaultDueDate(dueDate)
    if (dueDate === "none") {
      setTempDefaultRepeating("never")
    }
    session.endEditing(dueDateEditor)
  }

  const handleSaveDefaultRepeating = (repeating: TaskList["defaultRepeating"]) => {
    onUpdate({ ...list, defaultRepeating: repeating })
    setTempDefaultRepeating(repeating)
    session.endEditing(repeatingEditor)
  }

  const getDefaultDueDateDisplay = (dueDate: TaskList["defaultDueDate"]) => {
    switch (dueDate) {
      case "none": return t("listSettings.admin.noDefaultWhen")
      case "today": return t("time.today")
      case "tomorrow": return t("time.tomorrow")
      case "next_week": return t("time.nextWeek")
      default: return t("listSettings.admin.noDefaultWhen")
    }
  }

  const getDefaultRepeatingDisplay = (repeating: TaskList["defaultRepeating"]) => {
    switch (repeating) {
      case "daily": return t('repeating.daily')
      case "weekly": return t('repeating.weekly')
      case "monthly": return t('repeating.monthly')
      case "yearly": return t('repeating.yearly')
      case "custom": return t('repeating.custom')
      // "never" and anything unset are the same state: this task happens once.
      default: return t('repeating.oneTimeOnly')
    }
  }

  if (!canEditSettings) return null

  return (
    <>
      {/* Default Priority */}
      <div className="flex items-center justify-between">
        <Label className="text-sm theme-text-secondary">{t("listSettings.admin.defaultPriority")}</Label>
        <PriorityPicker
          value={tempDefaultPriority}
          onChange={(priority: number) => {
            setTempDefaultPriority(priority)
            onUpdate({ ...list, defaultPriority: priority as 0 | 1 | 2 | 3 })
          }}
          showLabel={false}
        />
      </div>

      {/* Default Assignee */}
      <div className="flex items-center justify-between">
        <Label className="text-sm theme-text-secondary">{t("listSettings.admin.defaultAssignee")}</Label>
        {editingDefaultAssignee ? (
          <div className="flex items-center space-x-2">
            <Select
              value={tempDefaultAssigneeType}
              onValueChange={handleDefaultAssigneeTypeChange}
            >
              <SelectTrigger className="w-48 theme-input">
                <SelectValue placeholder={t("listSettings.admin.selectDefaultAssignee")} />
              </SelectTrigger>
              <SelectContent className="z-above-modal">
                <SelectItem value="task_creator">{t("listSettings.admin.taskCreator")}</SelectItem>
                <SelectItem value="unassigned">{t("tasks.unassigned")}</SelectItem>
                {getDefaultAssigneeOptions().map(member => (
                  <SelectItem key={member.id} value={member.id} disabled={member.id in refusals}>
                    <div className="flex items-center space-x-2">
                      <Avatar className="w-4 h-4">
                        <AvatarImage src={member.image || "/placeholder.svg"} />
                        <AvatarFallback className="text-xs">
                          {member.name?.charAt(0) || member.email?.charAt(0)}
                        </AvatarFallback>
                      </Avatar>
                      <span>{member.name || member.email}</span>
                      {refusals[member.id] && <span className="text-xs theme-text-muted">{refusals[member.id]}</span>}
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : (
          <div
            className="flex items-center space-x-2 cursor-pointer hover:theme-bg-hover px-2 py-1 rounded"
            onClick={() => session.beginEditing(assigneeEditor)}
          >
            {getDefaultAssigneeDisplay()}
          </div>
        )}
      </div>

      {/* Default When */}
      <div className="flex items-center justify-between">
        <Label className="text-sm theme-text-secondary">{t("listSettings.admin.defaultWhen")}</Label>
        {editingDefaultDueDate ? (
          <div className="flex flex-col space-y-2">
            <div className="flex space-x-1">
              <Button
                variant="outline"
                size="sm"
                onClick={() => handleSaveDefaultDueDate("today")}
                className="text-xs px-2 py-1 theme-border theme-text-secondary hover:theme-bg-hover hover:theme-text-primary"
              >
                {t("time.today")}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => handleSaveDefaultDueDate("tomorrow")}
                className="text-xs px-2 py-1 theme-border theme-text-secondary hover:theme-bg-hover hover:theme-text-primary"
              >
                {t("time.tomorrow")}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => handleSaveDefaultDueDate("next_week")}
                className="text-xs px-2 py-1 theme-border theme-text-secondary hover:theme-bg-hover hover:theme-text-primary"
              >
                {t("listSettings.admin.nextWeek")}
              </Button>
            </div>
            <div className="flex space-x-1">
              <Button
                variant="outline"
                size="sm"
                onClick={() => handleSaveDefaultDueDate("none")}
                className="text-xs px-2 py-1 theme-border theme-text-secondary hover:theme-bg-hover hover:theme-text-primary"
              >
                {t("listSettings.admin.noDefaultWhenButton")}
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => session.endEditing(dueDateEditor)}
                className="px-2 py-1 theme-border theme-text-secondary"
              >
                <X className="w-4 h-4" />
              </Button>
            </div>
          </div>
        ) : (
          <div
            className="text-brand cursor-pointer hover:theme-bg-hover px-2 py-1 rounded"
            onClick={() => session.beginEditing(dueDateEditor)}
          >
            {getDefaultDueDateDisplay(tempDefaultDueDate)}
          </div>
        )}
      </div>

      {/* Default Repeating - Only show if there's a default due date */}
      {tempDefaultDueDate !== "none" && (
        <div className="flex items-center justify-between">
          <Label className="text-sm theme-text-secondary">{t("listSettings.admin.defaultRepeating")}</Label>
          {editingDefaultRepeating ? (
            <div className="flex items-center space-x-2">
              <Select
                value={tempDefaultRepeating}
                onValueChange={(value) => {
                  setTempDefaultRepeating(value as TaskList["defaultRepeating"])
                  // Save immediately but don't close editing state
                  onUpdate({ ...list, defaultRepeating: value as TaskList["defaultRepeating"] })
                }}
              >
                <SelectTrigger className="w-32 theme-input">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="z-above-modal">
                  <SelectItem value="never">{t('repeating.oneTimeOnly')}</SelectItem>
                  <SelectItem value="daily">{t('repeating.daily')}</SelectItem>
                  <SelectItem value="weekly">{t('repeating.weekly')}</SelectItem>
                  <SelectItem value="monthly">{t('repeating.monthly')}</SelectItem>
                  <SelectItem value="yearly">{t('repeating.yearly')}</SelectItem>
                </SelectContent>
              </Select>
              <Button
                variant="outline"
                size="sm"
                onClick={() => session.endEditing(repeatingEditor)}
                className="theme-border theme-text-secondary"
              >
                {t("actions.done")}
              </Button>
            </div>
          ) : (
            <div
              className="text-brand cursor-pointer hover:theme-bg-hover px-2 py-1 rounded"
              onClick={() => session.beginEditing(repeatingEditor)}
            >
              {getDefaultRepeatingDisplay(tempDefaultRepeating)}
            </div>
          )}
        </div>
      )}

      {/* Default When Time */}
      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <Label className="text-sm theme-text-secondary">{t("listSettings.admin.defaultWhenTime")}</Label>
          <TimePicker
            mode="string"
            value={tempDefaultDueTime || undefined}
            onChange={(time) => {
              // Handle three states:
              // - string (HH:MM) = specific time
              // - null = "all day" (preserve as null)
              // - undefined = no default time
              const timeString = typeof time === "string" ? time : null
              setTempDefaultDueTime(timeString)
              // Save null as-is (represents "all day"), not undefined
              onUpdate({ ...list, defaultDueTime: timeString })
            }}
            placeholder={t("listSettings.admin.noDefaultTime")}
            showAllDayOption={true}
            compact
            popoverClassName="z-above-modal"
          />
        </div>
        <p className="text-xs text-muted-foreground">
          {t("listSettings.admin.timezone", { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone })}
        </p>
      </div>
    </>
  )
}
