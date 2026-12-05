import type { MouseEvent } from 'react'

export const DEV_HOME = '/_dev'
export const DEV_AUTH = '/_dev/auth'
export const DEV_MEDIA = '/_dev/media'

const authReturnKey = 'bangpick.dev.auth-return'

export function rememberAuthReturn(event: MouseEvent<HTMLAnchorElement>) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey
    || event.shiftKey || event.altKey || event.currentTarget.origin !== window.location.origin) return

  try {
    const path = window.location.pathname.replace(/\/$/, '')
    sessionStorage.setItem(authReturnKey, path === DEV_MEDIA ? DEV_MEDIA : DEV_AUTH)
  } catch {
    // Google login can proceed when the browser blocks access to sessionStorage.
  }
}

export function currentDevPath() {
  const { pathname, search } = window.location
  if (pathname !== '/') return pathname.replace(/\/$/, '')

  let returnPath: string | null
  try {
    returnPath = sessionStorage.getItem(authReturnKey)
    if (returnPath === '1') returnPath = DEV_AUTH
    if (returnPath !== DEV_AUTH && returnPath !== DEV_MEDIA) return pathname
    sessionStorage.removeItem(authReturnKey)
  } catch {
    return pathname
  }

  // The backend sends both OAuth outcomes to the home page.
  window.history.replaceState(window.history.state, '', returnPath + search)
  return returnPath
}
