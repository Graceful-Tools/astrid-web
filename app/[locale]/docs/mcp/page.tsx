import { permanentRedirect } from 'next/navigation'

// Replaced by one page per tool (ADEV-418).
export default function McpDocsRedirect() {
  permanentRedirect('/docs/connections/claude-code')
}
