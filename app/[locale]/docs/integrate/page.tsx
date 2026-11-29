import { permanentRedirect } from 'next/navigation'

// Replaced by one page per tool, listed on the docs index (ADEV-418).
export default function IntegrateDocsRedirect() {
  permanentRedirect('/docs')
}
