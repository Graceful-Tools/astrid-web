import type { SVGProps } from "react"

/**
 * The icons in a header (a list's, a project's, task details', the sidebar's), at the size the
 * iPhone draws them (ADEV-1249). A 24 px box, because lucide leaves a margin inside it: the
 * drawn mark is 18 to 20 px, as SF Symbols come out at the apps' 17 pt headline.
 */
export const HEADER_ICON = "w-6 h-6"

/** The apps' Sort & Filters mark, `line.3.horizontal.decrease.circle`. lucide has no circled one. */
export function FilterCircleIcon({ className, ...rest }: SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      aria-hidden="true"
      data-icon="filter-circle"
      className={className}
      {...rest}
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M7.5 9.5h9M9 12.75h6M10.75 16h2.5" />
    </svg>
  )
}
