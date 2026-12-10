import type { MouseEvent } from 'react'

export const DEV_HOME = '/_dev'
export const DEV_AUTH = '/_dev/auth'
export const DEV_MEDIA = '/_dev/media'
export const DEV_VIEWER = '/_dev/viewer'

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

/** 개발 페이지에서 시작한 로그인이면 백엔드가 홈으로 보내는 OAuth 복귀 주소를 복원한다. */
export function restoreDevAuthReturn() {
  const { pathname, search } = window.location
  if (pathname !== '/') return

  let returnPath: string | null
  try {
    returnPath = sessionStorage.getItem(authReturnKey)
    if (returnPath === '1') returnPath = DEV_AUTH
    if (returnPath !== DEV_AUTH && returnPath !== DEV_MEDIA) return
    sessionStorage.removeItem(authReturnKey)
  } catch {
    return
  }

  window.history.replaceState(window.history.state, '', returnPath + search)
}
