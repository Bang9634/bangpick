import type { Member } from '@/auth/api'

// 가짜 로그인 상태. 새로고침해도 유지되도록 탭 단위 sessionStorage에 둔다.
const memberKey = 'bangpick.mock.member'
const loginParam = 'mockLogin'

export const mockCsrf = { headerName: 'X-CSRF-TOKEN', token: 'mock-csrf-token' }

const members: Record<Member['role'], Member> = {
  USER: { id: 'mock-user', displayName: '테스트 회원', role: 'USER' },
  ADMIN: { id: 'mock-admin', displayName: '테스트 관리자', role: 'ADMIN' },
}

export function mockLoginPath(role: Member['role'] = 'USER') {
  return `${window.location.origin}/?${loginParam}=${role}`
}

export function currentMember(): Member | null {
  try {
    const role = sessionStorage.getItem(memberKey)
    return role === 'USER' || role === 'ADMIN' ? members[role] : null
  } catch {
    return null
  }
}

export function setMockMember(role: Member['role'] | null) {
  try {
    if (role) sessionStorage.setItem(memberKey, role)
    else sessionStorage.removeItem(memberKey)
  } catch {
    // sessionStorage를 쓸 수 없으면 비로그인 상태로 동작한다.
  }
}

/** `?mockLogin=USER|ADMIN`으로 열면 가짜 로그인을 적용하고 주소에서 값을 지운다. */
export function applyMockLoginFromUrl() {
  const url = new URL(window.location.href)
  const role = url.searchParams.get(loginParam)
  if (role !== 'USER' && role !== 'ADMIN') return
  setMockMember(role)
  url.searchParams.delete(loginParam)
  window.history.replaceState(window.history.state, '', url)
}
