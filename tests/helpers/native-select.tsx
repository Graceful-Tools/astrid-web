/**
 * A native <select> in place of the Radix one, so a jsdom test can choose an option with
 * `fireEvent.change`. Use as `vi.mock('@/components/ui/select', () => import('../helpers/native-select'))`.
 * The trigger's id, aria-label and data-testid land on the <select>.
 */
import React from 'react'

type Props = { children?: React.ReactNode; [key: string]: unknown }

export const SelectTrigger = (_: Props) => null
export const SelectValue = (_: Props) => null
export const SelectContent = ({ children }: Props) => <>{children}</>
export const SelectItem = (_: Props) => null

interface Collected {
  trigger: Props
  items: Array<{ value: string; label: React.ReactNode }>
}

function collect(node: React.ReactNode, out: Collected) {
  React.Children.forEach(node, child => {
    if (!React.isValidElement<Props>(child)) return
    if (child.type === SelectTrigger) out.trigger = child.props
    else if (child.type === SelectItem) out.items.push({ value: String(child.props.value), label: child.props.children })
    else collect(child.props.children, out)
  })
}

export function Select({
  value,
  onValueChange,
  disabled,
  children,
}: {
  value?: string
  onValueChange?: (value: string) => void
  disabled?: boolean
  children?: React.ReactNode
}) {
  const out: Collected = { trigger: {}, items: [] }
  collect(children, out)
  const { id, 'aria-label': ariaLabel, 'data-testid': testId } = out.trigger as Record<string, string | undefined>
  return (
    <select
      id={id}
      aria-label={ariaLabel}
      data-testid={testId}
      value={value ?? ''}
      disabled={disabled}
      onChange={event => onValueChange?.(event.target.value)}
    >
      <option value="" />
      {out.items.map(item => (
        <option key={item.value} value={item.value}>
          {item.label}
        </option>
      ))}
    </select>
  )
}
