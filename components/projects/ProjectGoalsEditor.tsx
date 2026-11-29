"use client"

/**
 * Editing a project's goals and guardrails (ADEV-179), inside project settings. A controlled list
 * editor: the dialog owns the value and saves it with PUT /api/v1/projects/:id/goals.
 *
 * A goal or guardrail reads a number from a data source; nobody types the value (ADEV-434). So a goal
 * is its statement, where to read it from, and an optional target and date, and a guardrail is its
 * statement, where to read it from, and a limit.
 */
import React from "react"
import { Plus, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useLocale, useTranslations } from "@/lib/i18n/client"
import { formatRelativeFromNow } from "@/lib/i18n/date-format"
import { GoalSparkline } from "@/components/projects/GoalSparkline"
import {
  FIELD_MAX_CHARS,
  GOALS_MAX,
  GUARDRAILS_MAX,
  STATEMENT_MAX_CHARS,
  goalFreshness,
  goalProgress,
  goalSparkValues,
  type GoalMetric,
  type GoalsAndGuardrails,
  type MetricGuardrailCheck,
  type ProjectGoal,
  type ProjectGuardrail,
} from "@/lib/goals-guardrails"

interface ProjectGoalsEditorProps {
  value: GoalsAndGuardrails
  onChange: (value: GoalsAndGuardrails) => void
  /** Tasks that reported serving each goal, by goal id: the count the board's goals strip shows (ADEV-429). */
  workByGoal?: Record<string, number>
  /** The project's data sources by name. Absent when they cannot be read: the source is then a plain field. */
  dataSources?: Array<{ id: string; name: string }> | null
}

/** React keys for rows added here. Dropped before saving, so the server assigns g1, r1… */
let draftCounter = 0
const DRAFT = "-draft-"
const draftId = (prefix: string) => `${prefix}${DRAFT}${++draftCounter}`

const hasBothHalves = (source: { connectorId: string; metricKey: string }) =>
  source.connectorId.trim() !== "" && source.metricKey.trim() !== ""

/**
 * The value to send: rows added in this editor lose their draft key and get a server id, and a
 * source or metric check with only one half typed is left out until it is complete.
 */
export function withoutDraftIds(value: GoalsAndGuardrails): unknown {
  const strip = <T extends { id: string }>(item: T) => (item.id.includes(DRAFT) ? { ...item, id: undefined } : item)
  const goals = value.goals.map(goal => {
    if (!goal.metric?.source || hasBothHalves(goal.metric.source)) return strip(goal)
    const { source: _incomplete, ...metric } = goal.metric
    return strip({ ...goal, metric })
  })
  const guardrails = value.guardrails.map(rail => {
    if (rail.check?.type !== "metric" || hasBothHalves(rail.check.source)) return strip(rail)
    const { check: _incomplete, ...rest } = rail
    return strip(rest)
  })
  return { goals, guardrails }
}

/** Which way is better, from the target against the reading. With no reading yet it stays as it was. */
export function inferDirection(
  target: number,
  current: number | undefined,
  previous: GoalMetric["direction"] | undefined,
): GoalMetric["direction"] {
  if (current === undefined || current === target) return previous ?? "up"
  return target < current ? "down" : "up"
}

/** A number field's text as a number: empty clears it, anything unreadable leaves it as it was. */
function numberPatch(raw: string): number | undefined | null {
  if (raw.trim() === "") return undefined
  const n = Number(raw)
  return Number.isFinite(n) ? n : null
}

function Card({ testId, children }: { testId: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2 rounded-md border theme-border p-3" data-testid={testId}>
      {children}
    </div>
  )
}

function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-xs theme-text-secondary">
        {label}
      </label>
      {children}
    </div>
  )
}

/**
 * "Read it from": a select of the project's data sources by name, never a typed ID. With none yet it
 * links to where one is added; with no list at all (not readable here) it stays a plain field.
 */
function DataSourceField({
  id,
  value,
  dataSources,
  onChange,
}: {
  id: string
  value: string
  dataSources?: Array<{ id: string; name: string }> | null
  onChange: (connectorId: string) => void
}) {
  const { t } = useTranslations()
  if (!dataSources) {
    return <Input id={id} value={value} maxLength={FIELD_MAX_CHARS} onChange={event => onChange(event.target.value)} />
  }
  if (dataSources.length === 0 && !value) {
    return (
      <p className="text-xs theme-text-secondary" data-testid="project-data-source-none">
        <a href="#project-settings-sources" className="underline">
          {t("projectMode.goals.addDataSource")}
        </a>
      </p>
    )
  }
  // A stored source that is no longer listed stays selectable, so opening the editor never drops it.
  const options = !value || dataSources.some(source => source.id === value) ? dataSources : [...dataSources, { id: value, name: value }]
  return (
    <Select value={value || undefined} onValueChange={onChange}>
      <SelectTrigger id={id} data-testid="project-data-source-select">
        <SelectValue placeholder={t("projectMode.goals.chooseDataSource")} />
      </SelectTrigger>
      <SelectContent>
        {options.map(source => (
          <SelectItem key={source.id} value={source.id}>
            {source.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export function ProjectGoalsEditor({ value, onChange, workByGoal, dataSources }: ProjectGoalsEditorProps) {
  const { t } = useTranslations()
  const locale = useLocale()

  const setGoal = (index: number, patch: Partial<ProjectGoal>) =>
    onChange({ ...value, goals: value.goals.map((goal, i) => (i === index ? { ...goal, ...patch } : goal)) })
  /** Edit the metric block, starting it when absent; keys the server writes ride along untouched. */
  const metricWith = (index: number, patch: Partial<GoalMetric>): GoalMetric => ({
    ...(value.goals[index].metric ?? { direction: "up" }),
    ...patch,
  })
  const setMetric = (index: number, patch: Partial<GoalMetric>) => setGoal(index, { metric: metricWith(index, patch) })
  /**
   * A plain-number target also sets the metric's target; words stay prose. "Better when" is not
   * asked: it is read off the target against the reading.
   */
  const setTarget = (index: number, raw: string) => {
    const n = raw.trim() === "" ? NaN : Number(raw)
    const existing = value.goals[index].metric
    if (Number.isFinite(n)) {
      setGoal(index, { target: raw, metric: metricWith(index, { target: n, direction: inferDirection(n, existing?.current, existing?.direction) }) })
    } else if (existing?.target !== undefined) setGoal(index, { target: raw, metric: metricWith(index, { target: undefined }) })
    else setGoal(index, { target: raw })
  }
  const setSource = (index: number, patch: Partial<{ connectorId: string; metricKey: string }>) => {
    const source = { connectorId: "", metricKey: "", ...value.goals[index].metric?.source, ...patch }
    setMetric(index, { source: source.connectorId || source.metricKey ? source : undefined })
  }
  const setGuardrail = (index: number, patch: Partial<ProjectGuardrail>) =>
    onChange({ ...value, guardrails: value.guardrails.map((rail, i) => (i === index ? { ...rail, ...patch } : rail)) })
  const setCheck = (index: number, patch: Partial<MetricGuardrailCheck>) => {
    const existing = value.guardrails[index].check
    const check: MetricGuardrailCheck =
      existing?.type === "metric"
        ? existing
        : { type: "metric", source: { connectorId: "", metricKey: "" }, op: "<=", threshold: 0 }
    setGuardrail(index, { check: { ...check, ...patch } })
  }
  /** Linking a data source is what makes a guardrail enforced; clearing it makes it a stated one. */
  const setRailSource = (index: number, source: { connectorId: string; metricKey: string }) => {
    if (source.connectorId || source.metricKey) {
      const existing = value.guardrails[index].check
      const check: MetricGuardrailCheck =
        existing?.type === "metric" ? existing : { type: "metric", source, op: "<=", threshold: 0 }
      setGuardrail(index, { kind: "enforced", check: { ...check, source } })
    } else {
      setGuardrail(index, { kind: "stated", check: undefined })
    }
  }

  const removeButton = (onClick: () => void) => (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-label={t("projectMode.goals.remove")}
      title={t("projectMode.goals.remove")}
      onClick={onClick}
    >
      <X className="h-4 w-4" aria-hidden="true" />
    </Button>
  )

  return (
    <div className="space-y-4 text-sm theme-text-primary" data-testid="project-goals-editor">
      <p className="text-xs theme-text-secondary">{t("projectMode.goals.intro")}</p>

      <fieldset className="space-y-3">
        <legend className="font-medium">{t("projectMode.goals.goalsHeading")}</legend>
        {value.goals.map((goal, index) => {
          const metric = goal.metric
          const freshness = goalFreshness(goal)
          const reading = metric?.current !== undefined ? String(metric.current) : goal.current || undefined
          const age = freshness ? formatRelativeFromNow(-freshness.ageMs, locale) : ""
          const progress = goalProgress(goal)
          const served = workByGoal?.[goal.id] ?? 0
          return (
            <Card key={goal.id} testId="project-goal-row">
              <div className="flex items-center justify-between gap-2">
                <h4 className="font-medium" data-testid="project-goal-card-title">
                  {t("projectMode.goals.goalCardTitle", { n: String(index + 1) })}
                </h4>
                {removeButton(() => onChange({ ...value, goals: value.goals.filter((_, i) => i !== index) }))}
              </div>
              <Field id={`${goal.id}-statement`} label={t("projectMode.goals.goalLabel")}>
                <Input
                  id={`${goal.id}-statement`}
                  value={goal.statement}
                  maxLength={STATEMENT_MAX_CHARS}
                  placeholder={t("projectMode.goals.goalPlaceholder")}
                  onChange={event => setGoal(index, { statement: event.target.value })}
                />
              </Field>
              <div className="grid grid-cols-2 gap-2" data-testid="project-goal-source">
                <Field id={`${goal.id}-connector`} label={t("projectMode.goals.fromConnectorLabel")}>
                  <DataSourceField
                    id={`${goal.id}-connector`}
                    value={metric?.source?.connectorId ?? ""}
                    dataSources={dataSources}
                    onChange={connectorId => setSource(index, { connectorId })}
                  />
                </Field>
                <Field id={`${goal.id}-metric-key`} label={t("projectMode.goals.fromKeyLabel")}>
                  <Input
                    id={`${goal.id}-metric-key`}
                    value={metric?.source?.metricKey ?? ""}
                    maxLength={FIELD_MAX_CHARS}
                    onChange={event => setSource(index, { metricKey: event.target.value })}
                  />
                </Field>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Field id={`${goal.id}-target`} label={t("projectMode.goals.targetLabel")}>
                  <Input
                    id={`${goal.id}-target`}
                    value={goal.target ?? ""}
                    maxLength={FIELD_MAX_CHARS}
                    placeholder={t("projectMode.goals.targetPlaceholder")}
                    data-testid="project-goal-target"
                    onChange={event => setTarget(index, event.target.value)}
                  />
                </Field>
                <Field id={`${goal.id}-targetDate`} label={t("projectMode.goals.targetDateLabel")}>
                  <Input
                    id={`${goal.id}-targetDate`}
                    type="date"
                    value={goal.targetDate ?? ""}
                    data-testid="project-goal-target-date"
                    onChange={event => setGoal(index, { targetDate: event.target.value || undefined })}
                  />
                </Field>
              </div>
              {/* Never typed here: the data source's reading, or one an agent or the API recorded. */}
              {(metric?.source || reading !== undefined) && (
                <div className="space-y-1" data-testid="project-goal-current">
                  <span className="block text-xs theme-text-secondary">{t("projectMode.goals.currentLabel")}</span>
                  <p>
                    {reading !== undefined ? `${reading}${metric?.unit ? ` ${metric.unit}` : ""}` : t("projectMode.goals.noReading")}
                    {freshness && (
                      <span
                        className={`ml-2 text-xs ${freshness.stale ? "text-danger" : "theme-text-secondary"}`}
                        data-testid="project-goal-freshness"
                      >
                        {freshness.stale
                          ? t("projectMode.goals.staleSince", { age })
                          : t("projectMode.goals.updatedAgo", { age })}
                      </span>
                    )}
                    <span className="ml-2">
                      <GoalSparkline
                        values={goalSparkValues(goal)}
                        label={t("projectMode.goals.sparklineLabel", { goal: goal.measure ?? goal.statement })}
                      />
                    </span>
                  </p>
                </div>
              )}
              {(progress || served > 0) && (
                <p className="text-xs theme-text-secondary" data-testid="project-goal-live">
                  {progress?.percent != null && <span>{t("projectMode.goals.progressValue", { percent: String(progress.percent) })}</span>}
                  {progress?.met && <span className="ml-2">{t("projectMode.goals.targetMet")}</span>}
                  {served > 0 && <span className="ml-2">{t("projectMode.goals.workServed", { count: String(served) })}</span>}
                </p>
              )}
            </Card>
          )
        })}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={value.goals.length >= GOALS_MAX}
          data-testid="project-goals-add-goal"
          onClick={() => onChange({ ...value, goals: [...value.goals, { id: draftId("g"), statement: "" }] })}
        >
          <Plus className="mr-1 h-4 w-4" aria-hidden="true" />
          {t("projectMode.goals.addGoal")}
        </Button>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="font-medium">{t("projectMode.goals.guardrailsHeading")}</legend>
        {value.guardrails.map((rail, index) => {
          const check = rail.check?.type === "metric" ? rail.check : undefined
          return (
            <Card key={rail.id} testId="project-guardrail-row">
              <div className="flex items-center justify-between gap-2">
                <h4 className="font-medium" data-testid="project-guardrail-card-title">
                  {t("projectMode.goals.guardrailCardTitle", { n: String(index + 1) })}
                </h4>
                {removeButton(() => onChange({ ...value, guardrails: value.guardrails.filter((_, i) => i !== index) }))}
              </div>
              <Field id={`${rail.id}-statement`} label={t("projectMode.goals.guardrailLabel")}>
                <Input
                  id={`${rail.id}-statement`}
                  value={rail.statement}
                  maxLength={STATEMENT_MAX_CHARS}
                  placeholder={t("projectMode.goals.guardrailPlaceholder")}
                  onChange={event => setGuardrail(index, { statement: event.target.value })}
                />
              </Field>
              <div className="grid grid-cols-2 gap-2" data-testid="project-guardrail-source" title={t("projectMode.goals.kindHint")}>
                <Field id={`${rail.id}-connector`} label={t("projectMode.goals.fromConnectorLabel")}>
                  <DataSourceField
                    id={`${rail.id}-connector`}
                    value={check?.source.connectorId ?? ""}
                    dataSources={dataSources}
                    onChange={connectorId => setRailSource(index, { connectorId, metricKey: check?.source.metricKey ?? "" })}
                  />
                </Field>
                <Field id={`${rail.id}-metric-key`} label={t("projectMode.goals.fromKeyLabel")}>
                  <Input
                    id={`${rail.id}-metric-key`}
                    value={check?.source.metricKey ?? ""}
                    maxLength={FIELD_MAX_CHARS}
                    onChange={event => setRailSource(index, { connectorId: check?.source.connectorId ?? "", metricKey: event.target.value })}
                  />
                </Field>
              </div>
              {check && (
                <div className="grid grid-cols-2 gap-2" data-testid="project-guardrail-check">
                  <Field id={`${rail.id}-op`} label={t("projectMode.goals.limitLabel")}>
                    <Select value={check.op} onValueChange={op => setCheck(index, { op: op as MetricGuardrailCheck["op"] })}>
                      <SelectTrigger id={`${rail.id}-op`} data-testid="project-guardrail-op">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="<=">{t("projectMode.goals.limitAtMost")}</SelectItem>
                        <SelectItem value=">=">{t("projectMode.goals.limitAtLeast")}</SelectItem>
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field id={`${rail.id}-threshold`} label={t("projectMode.goals.thresholdLabel")}>
                    <Input
                      id={`${rail.id}-threshold`}
                      type="number"
                      inputMode="decimal"
                      value={check.threshold ?? ""}
                      data-testid="project-guardrail-threshold"
                      onChange={event => {
                        const n = numberPatch(event.target.value)
                        if (typeof n === "number") setCheck(index, { threshold: n })
                      }}
                    />
                  </Field>
                </div>
              )}
            </Card>
          )
        })}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={value.guardrails.length >= GUARDRAILS_MAX}
          data-testid="project-goals-add-guardrail"
          onClick={() =>
            onChange({ ...value, guardrails: [...value.guardrails, { id: draftId("r"), statement: "", kind: "stated" }] })
          }
        >
          <Plus className="mr-1 h-4 w-4" aria-hidden="true" />
          {t("projectMode.goals.addGuardrail")}
        </Button>
      </fieldset>
    </div>
  )
}
