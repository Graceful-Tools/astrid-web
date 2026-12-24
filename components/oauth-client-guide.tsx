/**
 * The grant types a manually created client can hold. The panel that explained when
 * one is needed is now a single line in the app manager (ADEV-1221).
 */
import type { GrantType } from '@/types/oauth'

export const GRANT_TYPE_OPTIONS: Array<{
  value: GrantType
  /** i18n keys — a module constant cannot call `t`, so the component resolves them. */
  labelKey: string
  descriptionKey: string
}> = [
  {
    value: 'client_credentials',
    labelKey: 'settingsPages.apiAccess.grants.clientCredentials.label',
    descriptionKey: 'settingsPages.apiAccess.grants.clientCredentials.description',
  },
  {
    value: 'authorization_code',
    labelKey: 'settingsPages.apiAccess.grants.authorizationCode.label',
    descriptionKey: 'settingsPages.apiAccess.grants.authorizationCode.description',
  },
  {
    value: 'refresh_token',
    labelKey: 'settingsPages.apiAccess.grants.refreshToken.label',
    descriptionKey: 'settingsPages.apiAccess.grants.refreshToken.description',
  },
]
