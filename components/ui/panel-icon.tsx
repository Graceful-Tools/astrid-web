import type { SVGProps } from "react"

interface PanelIconProps extends SVGProps<SVGSVGElement> {
  /** Which edge holds the filled rail: "right" is the messages pane, "left" the sidebar. */
  side: "left" | "right"
}

/**
 * The iPad app's panel icon (ADEV-1244): a rounded window outline with a filled
 * rail inset at one side. SF Symbols `rectangle.trailingthird.inset.filled`
 * (right) and its mirror `rectangle.leadingthird.inset.filled` (left). The same
 * icon whether the pane is open or closed.
 */
export function PanelIcon({ side, className, ...rest }: PanelIconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      aria-hidden="true"
      data-panel-icon={side}
      className={className}
      {...rest}
    >
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <rect x={side === "right" ? 14.5 : 5.5} y="6.5" width="4" height="11" rx="1" fill="currentColor" stroke="none" />
    </svg>
  )
}
