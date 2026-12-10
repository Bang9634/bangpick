import { http, HttpResponse } from 'msw'
import { currentMember, mockCsrf, mockLoginPath, setMockMember } from '../session'

export function hasValidCsrf(request: Request) {
  return request.headers.get(mockCsrf.headerName) === mockCsrf.token
}

// contracts/README.md의 "회원 세션과 관리자 API"를 따른다.
export const authHandlers = [
  http.get('/api/auth/options', () => HttpResponse.json({ loginPath: mockLoginPath() })),

  http.get('/api/me', () => {
    const member = currentMember()
    return member ? HttpResponse.json(member) : new HttpResponse(null, { status: 401 })
  }),

  http.get('/api/auth/csrf', () =>
    currentMember() ? HttpResponse.json(mockCsrf) : new HttpResponse(null, { status: 401 })),

  http.post('/api/auth/logout', ({ request }) => {
    if (!hasValidCsrf(request)) return new HttpResponse(null, { status: 403 })
    setMockMember(null)
    return new HttpResponse(null, { status: 204 })
  }),

  http.get('/api/admin/access', () => {
    const member = currentMember()
    const status = !member ? 401 : member.role === 'ADMIN' ? 204 : 403
    return new HttpResponse(null, { status })
  }),
]
