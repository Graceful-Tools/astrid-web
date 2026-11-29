import { enabledConnectionCatalog } from "@/lib/connections/catalog"
import { DocsIndexClient } from "./docs-index-client"

/**
 * The docs index. The connection list is astrid-core's catalog (ADEV-441), asked here on the server
 * so it is in the rendered page rather than waiting for the browser's rules to load.
 */
export default function APIDocsPage() {
  const connections = enabledConnectionCatalog().map(({ id, name }) => ({ id, name }))
  return <DocsIndexClient connections={connections} />
}
