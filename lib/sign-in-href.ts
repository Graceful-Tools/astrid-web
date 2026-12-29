/**
 * The sign-in address for someone signed out on the page they are on now, carrying that page's
 * path and query as `callbackUrl` so sign-in returns them to it (ADEV-1464). Browser only: call it
 * from an effect or a handler. The bare home page is where sign-in goes anyway, so it adds nothing.
 */
export function signInHrefForCurrentPage(): string {
  const address = window.location.pathname + window.location.search
  return address === '/' ? '/auth/signin' : `/auth/signin?callbackUrl=${encodeURIComponent(address)}`
}
