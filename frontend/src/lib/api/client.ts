// 백엔드 /api 호출의 공통 규칙을 한곳에 둔다.
// 스토리지 임시 URL 전송은 쿠키·토큰을 보내지 않는 별도 경로라서 media/api.ts의 objectTransfer가 담당한다.

export class ApiError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

type Csrf = { headerName: string; token: string }

export async function csrfHeaders(signal?: AbortSignal): Promise<Record<string, string>> {
  const response = await apiFetch('/auth/csrf', { signal })
  if (response.status === 401) throw new ApiError(401, '다시 로그인하세요.')
  if (!response.ok) throw new ApiError(response.status, '요청에 필요한 인증 정보를 가져오지 못했습니다.')
  const { headerName, token } = await response.json() as Csrf
  return { [headerName]: token }
}

export type ApiRequest = {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  payload?: object
  headers?: Record<string, string>
  /** 회원 세션으로 상태를 바꾸는 요청이면 CSRF 헤더를 붙인다. */
  csrf?: boolean
  signal?: AbortSignal
}

export async function apiFetch(path: string,
  { method = 'GET', payload, headers = {}, csrf = false, signal }: ApiRequest = {}): Promise<Response> {
  const requestHeaders = { ...headers, ...(csrf ? await csrfHeaders(signal) : {}) }
  if (payload) requestHeaders['Content-Type'] = 'application/json'
  return fetch(`/api${path}`, {
    method,
    body: payload ? JSON.stringify(payload) : undefined,
    headers: requestHeaders,
    signal,
    cache: 'no-store',
    redirect: 'error',
  })
}

export type ErrorMessages = Partial<Record<number, string>> & { fallback: string }

/** 본문 없는 응답(204)을 기대하는 요청. 2xx가 아니면 ApiError를 던진다. */
export async function apiNoContent(path: string, request: ApiRequest, messages: ErrorMessages): Promise<void> {
  const response = await apiFetch(path, request)
  if (!response.ok) throw new ApiError(response.status, messages[response.status] ?? messages.fallback)
}

/** 응답이 2xx가 아니면 상태 코드별 안내 문구를 담은 ApiError를 던진다. */
export async function apiJson<T>(path: string, request: ApiRequest, messages: ErrorMessages): Promise<T> {
  const response = await apiFetch(path, request)
  if (!response.ok) throw new ApiError(response.status, messages[response.status] ?? messages.fallback)
  return response.json() as Promise<T>
}
