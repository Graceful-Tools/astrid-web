import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderLegacyApiRoutesModule, scanLegacyApiRoutes } from './lib/legacy-api-route-scan'

const out = join(process.cwd(), 'lib', 'legacy-api-routes.generated.ts')
writeFileSync(out, renderLegacyApiRoutesModule(scanLegacyApiRoutes()))
console.log(`wrote ${out}`)
