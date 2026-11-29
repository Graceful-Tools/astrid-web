import { permanentRedirect } from 'next/navigation'

// Replaced by one page per tool (ADEV-418).
export default function LoopsDocsRedirect() {
  permanentRedirect('/docs/connections/claude-code')
}
