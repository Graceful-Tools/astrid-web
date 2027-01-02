"use client"

/**
 * Settings > Import tasks (ADEV-1733): choose a file, see what would be created, then confirm.
 * The server reads the file and decides everything shown here (POST /api/v1/import/tasks); nothing
 * is written until Import is pressed. Microsoft To Do joins the choices once its export exists.
 */
import { useRef, useState } from "react"
import Link from "next/link"
import { AlertCircle, CheckCircle, FileUp, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { apiPost, refusalReason } from "@/lib/api"
import type { ImportCommitResult, ImportFormat, ImportPlan } from "@/lib/importers/types"
import { useTranslations } from "@/lib/i18n/client"
import { SettingsColumn } from "./SettingsColumn"

/** The host refuses a request body over 4.5 MB, and the file is quoted inside one. */
const MAX_FILE_MB = 4
/** How many names or rows to spell out before "and N more". */
const SHOWN = 10

interface ImportSettingsProps {
  onNavigate: (page: string) => void
}

type Busy = "checking" | "importing" | null

export default function ImportSettings(_props: ImportSettingsProps) {
  const { t } = useTranslations()
  const fileInput = useRef<HTMLInputElement>(null)
  const [format, setFormat] = useState<ImportFormat>("csv")
  const [file, setFile] = useState<{ name: string; content: string } | null>(null)
  const [plan, setPlan] = useState<ImportPlan | null>(null)
  const [result, setResult] = useState<ImportCommitResult | null>(null)
  const [busy, setBusy] = useState<Busy>(null)
  const [error, setError] = useState<string | null>(null)

  const more = (total: number) =>
    total > SHOWN ? ` ${t("settingsPages.importTasks.andMore", { count: String(total - SHOWN) })}` : ""
  const nameList = (names: string[]) => `${names.slice(0, SHOWN).join(", ")}${more(names.length)}`

  const preview = async (kind: ImportFormat, content: string) => {
    setBusy("checking")
    setError(null)
    setPlan(null)
    setResult(null)
    try {
      const response = await apiPost("/api/v1/import/tasks", { format: kind, content, dryRun: true })
      setPlan(await response.json())
    } catch (failure) {
      setError(refusalReason(failure) ?? t("settingsPages.importTasks.checkFailed"))
    } finally {
      setBusy(null)
    }
  }

  const handleFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const chosen = event.target.files?.[0]
    // Cleared so choosing the same file again is still a change: that is how an import is resumed.
    event.target.value = ""
    if (!chosen) return
    setFile(null)
    setPlan(null)
    setResult(null)
    if (chosen.size > MAX_FILE_MB * 1_000_000) {
      setError(t("settingsPages.importTasks.tooLarge", { size: String(MAX_FILE_MB) }))
      return
    }
    const content = await chosen.text().catch(() => null)
    if (content === null || !content.trim()) {
      setError(t(content === null ? "settingsPages.importTasks.checkFailed" : "settingsPages.importTasks.emptyFile"))
      return
    }
    setFile({ name: chosen.name, content })
    await preview(format, content)
  }

  const handleFormat = (kind: ImportFormat) => {
    setFormat(kind)
    setError(null)
    if (file && !result) void preview(kind, file.content)
  }

  const handleImport = async () => {
    if (!file || !plan || busy) return
    setBusy("importing")
    setError(null)
    try {
      const response = await apiPost("/api/v1/import/tasks", { format, content: file.content, dryRun: false })
      setResult(await response.json())
    } catch (failure) {
      setError(refusalReason(failure) ?? t("settingsPages.importTasks.commitFailed"))
    } finally {
      setPlan(null)
      setFile(null)
      setBusy(null)
    }
  }

  const choices: { kind: ImportFormat; label: string; help: string }[] = [
    { kind: "csv", label: t("settingsPages.importTasks.csv"), help: t("settingsPages.importTasks.csvHelp") },
    { kind: "linear", label: t("settingsPages.importTasks.linear"), help: t("settingsPages.importTasks.linearHelp") },
  ]

  return (
    <div className="p-2 sm:p-4" data-testid="import-settings">
      <SettingsColumn>
        <div className="flex items-center space-x-3">
          <FileUp className="w-8 h-8 shrink-0 text-category-blue" aria-hidden="true" />
          <div>
            <h1 className="text-2xl font-bold theme-text-primary">{t("settingsPages.importTasks.title")}</h1>
            <p className="theme-text-muted">{t("settingsPages.importTasks.description")}</p>
          </div>
        </div>

        <Card className="theme-bg-secondary theme-border">
          <CardContent className="space-y-4 pt-6">
            <fieldset className="space-y-3" disabled={busy !== null}>
              <legend className="pb-2 font-medium theme-text-primary">{t("settingsPages.importTasks.sourceTitle")}</legend>
              {choices.map(({ kind, label, help }) => (
                <label key={kind} className="flex items-start gap-3 cursor-pointer">
                  <input
                    type="radio"
                    name="import-format"
                    value={kind}
                    checked={format === kind}
                    onChange={() => handleFormat(kind)}
                    aria-labelledby={`import-format-${kind}-label`}
                    aria-describedby={`import-format-${kind}`}
                    className="mt-1 accent-brand"
                  />
                  <span>
                    <span id={`import-format-${kind}-label`} className="block theme-text-primary">{label}</span>
                    <span id={`import-format-${kind}`} className="block text-sm theme-text-muted">{help}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            <input
              ref={fileInput}
              type="file"
              accept=".csv,text/csv"
              onChange={handleFile}
              className="hidden"
              aria-label={t("settingsPages.importTasks.chooseFile")}
              data-testid="import-file"
            />
            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="button"
                variant={plan ? "outline" : "default"}
                disabled={busy !== null}
                onClick={() => fileInput.current?.click()}
              >
                {t(file || result ? "settingsPages.importTasks.chooseAnother" : "settingsPages.importTasks.chooseFile")}
              </Button>
              {file && <span className="min-w-0 break-all text-sm theme-text-muted">{file.name}</span>}
            </div>
          </CardContent>
        </Card>

        {busy && (
          <p role="status" className="flex items-center gap-2 theme-text-muted">
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            {t(busy === "checking" ? "settingsPages.importTasks.checking" : "settingsPages.importTasks.importing")}
          </p>
        )}

        {error && (
          <div role="alert" className="flex items-start gap-2 rounded-lg p-4 bg-danger-subtle text-theme-primary">
            <AlertCircle className="w-5 h-5 shrink-0 text-danger" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {plan && (
          <Card className="theme-bg-secondary theme-border" data-testid="import-preview">
            <CardHeader>
              <CardTitle className="theme-text-primary">{t("settingsPages.importTasks.previewTitle")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 theme-text-primary wrap-anywhere">
              {plan.toCreate > 0 ? (
                <div>
                  <p className="font-medium">{t("settingsPages.importTasks.toCreate", { count: String(plan.toCreate) })}</p>
                  <ul className="list-disc list-inside text-sm theme-text-muted">
                    {plan.sampleTitles.map((title, index) => <li key={index}>{title}</li>)}
                  </ul>
                  {plan.toCreate > plan.sampleTitles.length && (
                    <p className="text-sm theme-text-muted">
                      {t("settingsPages.importTasks.andMore", { count: String(plan.toCreate - plan.sampleTitles.length) })}
                    </p>
                  )}
                </div>
              ) : (
                <p>{t("settingsPages.importTasks.nothingNew")}</p>
              )}
              {plan.toCreate > 0 && plan.alreadyImported > 0 && (
                <p>{t("settingsPages.importTasks.alreadyImported", { count: String(plan.alreadyImported) })}</p>
              )}
              {plan.listsToCreate.length > 0 && (
                <p>{t("settingsPages.importTasks.newLists", { names: nameList(plan.listsToCreate) })}</p>
              )}
              {plan.toCreate > 0 && plan.listsExisting.length > 0 && (
                <p>{t("settingsPages.importTasks.existingLists", { names: nameList(plan.listsExisting) })}</p>
              )}
              {plan.unmatchedAssignees.length > 0 && (
                <p>{t("settingsPages.importTasks.unmatched", { names: nameList(plan.unmatchedAssignees) })}</p>
              )}
              {plan.warnings.length > 0 && (
                <div>
                  <p className="font-medium">{t("settingsPages.importTasks.notes")}</p>
                  <ul className="text-sm theme-text-muted">
                    {plan.warnings.slice(0, SHOWN).map(warning => <li key={warning}>{warning}</li>)}
                    {plan.warnings.length > SHOWN && <li>{more(plan.warnings.length).trim()}</li>}
                  </ul>
                </div>
              )}
              {plan.toCreate > 0 && (
                <Button type="button" disabled={busy !== null} onClick={handleImport} data-testid="import-confirm">
                  {t("settingsPages.importTasks.confirm")}
                </Button>
              )}
            </CardContent>
          </Card>
        )}

        {result && (
          <Card className="theme-bg-secondary theme-border" role="status" data-testid="import-result">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 theme-text-primary">
                <CheckCircle className="w-5 h-5 text-success" aria-hidden="true" />
                {t("settingsPages.importTasks.doneTitle")}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 theme-text-primary wrap-anywhere">
              <p>{t("settingsPages.importTasks.created", { count: String(result.created) })}</p>
              {result.failed.length > 0 && (
                <div>
                  <p className="font-medium">
                    {t("settingsPages.importTasks.failed", { count: String(result.failed.length) })}
                  </p>
                  <ul className="text-sm theme-text-muted">
                    {result.failed.slice(0, SHOWN).map(({ line, error: reason }) => (
                      <li key={line}>{t("settingsPages.importTasks.rowFailed", { row: String(line), error: reason })}</li>
                    ))}
                    {result.failed.length > SHOWN && <li>{more(result.failed.length).trim()}</li>}
                  </ul>
                </div>
              )}
              <Button asChild variant="outline">
                <Link href="/">{t("settingsPages.importTasks.openTasks")}</Link>
              </Button>
            </CardContent>
          </Card>
        )}
      </SettingsColumn>
    </div>
  )
}
