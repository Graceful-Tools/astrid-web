"use client"

import { useState, useEffect } from "react"
import { formatConciseClockTime } from "@/lib/i18n/date-format"
import { Button } from "./button"
import { Popover, PopoverContent, PopoverTrigger } from "./popover"
import { Check, Clock } from "lucide-react"
import { useTranslations } from "@/lib/i18n/client"
import { QUICK_TIMES } from "@/lib/core-rules/quick-times"

interface TimePickerProps {
  value?: Date | string | null
  onChange: (time: Date | string | null) => void
  placeholder?: string
  className?: string
  showAllDayOption?: boolean
  compact?: boolean
  mode?: "date" | "string" // "date" returns Date objects, "string" returns HH:MM format
  label?: string
  popoverClassName?: string // Additional className for the PopoverContent (e.g., for z-index overrides)
  /**
   * A task's due time (ADEV-1188): core's Morning/Afternoon/Evening/Night picks as full-width rows
   * under a red, ticked "All day" that comes first, and any minute. Other callers (reminder
   * settings) keep the 9am/Noon/5pm presets.
   */
  dueTime?: boolean
  /** Open state, when the parent owns it (task detail's session tracks the edit). */
  open?: boolean
  onOpenChange?: (open: boolean) => void
}

// Any minute (ADEV-1188: the iPhone and iPad pick any minute, not steps of five)
const MINUTE_OPTIONS = Array.from({ length: 60 }, (_, i) => i)

// Generate hour options (1-12)
const HOUR_OPTIONS = Array.from({ length: 12 }, (_, i) => i + 1)

export function TimePicker({
  value,
  onChange,
  placeholder,
  className = "",
  showAllDayOption = true,
  compact = false,
  mode = "date",
  label,
  popoverClassName = "",
  dueTime = false,
  open,
  onOpenChange,
}: TimePickerProps) {
  const { t, locale } = useTranslations()
  const [ownOpen, setOwnOpen] = useState(false)
  const isOpen = open ?? ownOpen
  const setIsOpen = (next: boolean) => {
    setOwnOpen(next)
    onOpenChange?.(next)
  }
  const [hours, setHours] = useState<number>(5)
  const [minutes, setMinutes] = useState<number>(0)
  const [period, setPeriod] = useState<"AM" | "PM">("PM")
  const [hasChanges, setHasChanges] = useState(false)

  // Quick time options
  const quickTimes = [
    { label: "9am", hours: 9, minutes: 0, period: "AM" as const },
    { label: t("time.noon"), hours: 12, minutes: 0, period: "PM" as const },
    { label: "5pm", hours: 5, minutes: 0, period: "PM" as const },
  ]

  // Initialize from value prop
  useEffect(() => {
    if (value) {
      let date: Date

      if (typeof value === "string") {
        // Two string formats are passed in: bare "HH:MM" (reminder settings)
        // and full ISO timestamps "YYYY-MM-DDTHH:MM:SS.sssZ" (task fields,
        // which round-trip as strings through IndexedDB cache hydration).
        // The split-on-colon parser produces nonsense for ISO strings —
        // parseInt("2025-04-29T22") returns 2025, then setHours(2025)
        // overflows and the picker lands on ~9am. Detect ISO and use Date.
        const looksLikeIso = value.length > 5 && (value.includes("T") || value.includes("-"))
        if (looksLikeIso) {
          date = new Date(value)
        } else {
          const [hourStr, minuteStr] = value.split(':')
          const hour24 = parseInt(hourStr)
          const mins = parseInt(minuteStr)
          date = new Date()
          date.setHours(hour24, mins, 0, 0)
        }
      } else {
        // Handle Date object
        date = new Date(value)
      }
      
      let hour12 = date.getHours()
      const mins = date.getMinutes()
      const ampm = hour12 >= 12 ? "PM" : "AM"
      
      // Convert to 12-hour format
      if (hour12 === 0) hour12 = 12
      else if (hour12 > 12) hour12 = hour12 - 12

      setHours(hour12)
      // Reminder settings keep five-minute steps; a due time keeps the minute it has
      setMinutes(dueTime ? mins : Math.round(mins / 5) * 5)
      setPeriod(ampm)
    } else {
      // Default to 5pm if no value
      setHours(5)
      setMinutes(0)
      setPeriod("PM")
    }
    setHasChanges(false) // Reset changes when value changes
  }, [value, dueTime])

  // Reset changes when popover opens
  useEffect(() => {
    if (isOpen) {
      setHasChanges(false)
    }
  }, [isOpen])

  // Update internal state only (don't trigger onChange)
  const updateTimeSelection = (newHours?: number, newMinutes?: number, newPeriod?: "AM" | "PM") => {
    if (newHours !== undefined) setHours(newHours)
    if (newMinutes !== undefined) setMinutes(newMinutes)
    if (newPeriod !== undefined) setPeriod(newPeriod)
    setHasChanges(true) // Mark that user has made changes
  }

  // Apply the time change and trigger onChange
  const handleTimeConfirm = (newHours?: number, newMinutes?: number, newPeriod?: "AM" | "PM") => {
    const finalHours = newHours !== undefined ? newHours : hours
    const finalMinutes = newMinutes !== undefined ? newMinutes : minutes
    const finalPeriod = newPeriod !== undefined ? newPeriod : period

    setHours(finalHours)
    setMinutes(finalMinutes)
    setPeriod(finalPeriod)

    // Convert to 24-hour format
    const hour24 = finalPeriod === "AM" 
      ? (finalHours === 12 ? 0 : finalHours)
      : (finalHours === 12 ? 12 : finalHours + 12)

    if (mode === "string") {
      // Return HH:MM string format
      const timeString = `${hour24.toString().padStart(2, "0")}:${finalMinutes.toString().padStart(2, "0")}`
      onChange(timeString)
    } else {
      // Return Date object
      const now = new Date()
      const newTime = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour24, finalMinutes)
      onChange(newTime)
    }
  }

  const handleClear = () => {
    onChange(null)
    setIsOpen(false)
  }

  const handleQuickTime = (quickTime: typeof quickTimes[0]) => {
    handleTimeConfirm(quickTime.hours, quickTime.minutes, quickTime.period)
    setHasChanges(false)
    setIsOpen(false)
  }

  // Core's pick: that hour on the hour, "AM"/"PM" as the 12-hour columns hold it
  const handleDuePick = (hour24: number) => {
    handleTimeConfirm(hour24 % 12 === 0 ? 12 : hour24 % 12, 0, hour24 >= 12 ? "PM" : "AM")
    setHasChanges(false)
    setIsOpen(false)
  }

  const handleSetTime = () => {
    handleTimeConfirm()
    setHasChanges(false)
    setIsOpen(false)
  }

  const formatDisplayTime = (h: number, m: number, p: "AM" | "PM"): string => {
    const hourStr = h.toString()
    const minuteStr = m === 0 ? "" : `:${m.toString().padStart(2, "0")}`
    const periodStr = p.toLowerCase()
    return `${hourStr}${minuteStr}${periodStr}`
  }

  const displayValue = value 
    ? formatDisplayTime(hours, minutes, period)
    : placeholder ?? t("time.selectTime")

  // Note: previously the mobile branch used a native `<input type="time">`
  // overlay. iOS fired onChange on each wheel commit, which routed through
  // the parent's onChange and immediately closed edit mode — there was no
  // way to confirm a multi-wheel edit (hour, minute, AM/PM). The popover
  // below has explicit "Set Time" / quick-preset buttons, so we use it on
  // both desktop and mobile for consistent confirm-then-save UX.

  return (
    <div className={className}>
      {label && <label className="text-sm text-muted-foreground mb-1 block">{label}</label>}
      <Popover open={isOpen} onOpenChange={setIsOpen}>
        <PopoverTrigger asChild>
          {dueTime ? (
            // The time itself opens the picker: one tap (ADEV-1188)
            <button
              type="button"
              data-testid="time-picker-trigger"
              className={`px-2 py-1 rounded cursor-pointer theme-surface-hover ${value ? "text-brand" : "theme-text-muted"}`}
            >
              {displayValue}
            </button>
          ) : (
            <Button
              variant="outline"
              className={`justify-start text-left font-normal ${
                compact
                  ? "h-8 px-2 text-sm"
                  : "h-9 px-3"
              } ${!value && "text-muted-foreground"} ${
                mode === "string" ? "w-auto min-w-32" : ""
              }`}
            >
              <Clock className="mr-2 h-4 w-4" />
              {displayValue}
            </Button>
          )}
        </PopoverTrigger>
        <PopoverContent className={`w-auto! p-0 ${popoverClassName}`} align="start">
          <style>{`
            .time-picker-scroll::-webkit-scrollbar {
              display: none;
            }
            .time-picker-scroll {
              scrollbar-width: none;
              -ms-overflow-style: none;
            }
          `}</style>
          {dueTime && (
            <div className="flex flex-col gap-0.5 p-1 border-b min-w-56" data-testid="time-picker-rows">
              {/* Clearing comes first, in red, ticked when there is no time (iOS parity, ADEV-1188) */}
              {showAllDayOption && (
                <button
                  type="button"
                  onClick={handleClear}
                  className="flex w-full items-center justify-between rounded px-2 py-1.5 text-sm text-danger hover:bg-accent"
                >
                  {t('time.allDay')}
                  {!value && <Check className="h-4 w-4" aria-hidden />}
                </button>
              )}
              {QUICK_TIMES.map(({ key, hour }) => {
                const at = new Date(2000, 0, 1, hour)
                const chosen = !!value && (hours % 12) + (period === "PM" ? 12 : 0) === hour && minutes === 0
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => handleDuePick(hour)}
                    className="flex w-full items-center justify-between rounded px-2 py-1.5 text-sm hover:bg-accent"
                  >
                    <span>{t(key)} <span className="text-muted-foreground">({formatConciseClockTime(at, locale).toUpperCase()})</span></span>
                    {chosen && <Check className="h-4 w-4" aria-hidden />}
                  </button>
                )
              })}
            </div>
          )}
          <div className="flex">
            {/* Hours */}
            <div className="border-r w-12">
              <div className="h-32 overflow-y-auto time-picker-scroll">
                <div className="px-2 py-1">
                  {HOUR_OPTIONS.map((hour) => (
                    <button
                      key={hour}
                      onClick={() => updateTimeSelection(hour, undefined, undefined)}
                      className={`w-full text-sm hover:bg-accent hover:text-accent-foreground rounded px-1 py-0.5 min-h-6 ${
                        hours === hour ? "bg-accent text-accent-foreground" : ""
                      }`}
                    >
                      {hour}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Minutes */}
            <div className="border-r w-12">
              <div className="h-32 overflow-y-auto time-picker-scroll">
                <div className="px-2 py-1">
                  {MINUTE_OPTIONS.map((minute) => (
                    <button
                      key={minute}
                      onClick={() => updateTimeSelection(undefined, minute, undefined)}
                      className={`w-full text-sm hover:bg-accent hover:text-accent-foreground rounded px-1 py-0.5 min-h-6 ${
                        minutes === minute ? "bg-accent text-accent-foreground" : ""
                      }`}
                    >
                      {minute.toString().padStart(2, "0")}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* AM/PM */}
            <div className="w-10">
              <div className="p-1">
                {["AM", "PM"].map((p) => (
                  <button
                    key={p}
                    onClick={() => updateTimeSelection(undefined, undefined, p as "AM" | "PM")}
                    className={`w-full text-sm hover:bg-accent hover:text-accent-foreground rounded px-1 py-0.5 min-h-6 mb-0.5 ${
                      period === p ? "bg-accent text-accent-foreground" : ""
                    }`}
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Set Time button and Quick time buttons */}
          <div className="border-t p-2">
            {/* Set Time button */}
            <Button
              onClick={handleSetTime}
              variant={hasChanges ? "default" : "outline"}
              className={`w-full mb-3 text-sm transition-all ${
                hasChanges 
                  ? "bg-primary text-primary-foreground hover:bg-primary/90" 
                  : "text-muted-foreground hover:bg-accent hover:text-accent-foreground"
              }`}
              size="sm"
            >
              {t("time.setTime")}
            </Button>

            {!dueTime && (
              <>
                <div className="text-xs text-muted-foreground mb-2">{t("time.quickSelect")}</div>
                <div className="flex space-x-1 mb-2">
                  {quickTimes.map((quickTime) => (
                    <Button
                      key={quickTime.label}
                      variant="outline"
                      size="sm"
                      onClick={() => handleQuickTime(quickTime)}
                      className="text-xs px-2 py-1 h-auto"
                    >
                      {quickTime.label}
                    </Button>
                  ))}
                </div>
              </>
            )}

            {/* All Day button */}
            {showAllDayOption && !dueTime && (
              <Button
                variant="ghost"
                size="sm"
                onClick={handleClear}
                className="w-full text-xs"
              >
                {t('time.allDay')}
              </Button>
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  )
}

// Helper function to convert HH:MM string to Date object for today
export function timeStringToDate(timeString: string | null | undefined): Date | null {
  if (!timeString) return null
  
  const [hours, minutes] = timeString.split(':').map(Number)
  if (isNaN(hours) || isNaN(minutes)) return null
  
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes)
}

// Helper function to convert Date object to HH:MM string
export function dateToTimeString(date: Date | null | undefined): string | null {
  if (!date) return null
  
  const hours = date.getHours().toString().padStart(2, "0")
  const minutes = date.getMinutes().toString().padStart(2, "0")
  return `${hours}:${minutes}`
}

// Helper function to format time in concise format (10am, 9pm, 9:30pm)
export function formatConciseTime(date: Date | null | undefined, locale?: string | null): string | null {
  if (!date) return null
  // "5pm" in English; the reader's own short time elsewhere (AWTD-1601).
  return formatConciseClockTime(date, locale)
}