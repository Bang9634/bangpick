import type { MouseEvent } from 'react'

export const DEV_HOME = '/_dev'
export const DEV_AUTH = '/_dev/auth'
export const DEV_MEDIA = '/_dev/media'

const authReturnKey = 'bangpick.dev.auth-return'

export function rememberAuthReturn(event: MouseEvent<HTMLAnchorElement>) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey
    || event.shiftKey || event.altKey || event.currentTarget.origin !== window.location.origin) return

  try {
    sessionStorage.setItem(authReturnKey, '1')
  } catch {
    // Google login can proceed when the browser blocks access to sessionStorage.
  }
}

/** 백엔드는 OAuth 결과와 관계없이 홈으로 돌려보내므로, 개발 페이지에서 시작한 로그인이면 인증 테스트로 되돌린다. */
export function restoreDevAuthReturn() {
  const { pathname, search } = window.location
  if (pathname !== '/') return

  try {
    if (sessionStorage.getItem(authReturnKey) !== '1') return
    sessionStorage.removeItem(authReturnKey)
  } catch {
    return
  }

  window.history.replaceState(window.history.state, '', DEV_AUTH + search)
}
