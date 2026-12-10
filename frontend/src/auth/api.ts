import { apiFetch, ApiError } from '@/lib/api/client'

export type Member = { id: string; displayName: string | null; role: 'USER' | 'ADMIN' }
type Options = { loginPath: string | null }

export type Account = { loginPath: string | null; member: Member | null }

export async function loadAccount(signal?: AbortSignal): Promise<Account> {
  const options = await apiFetch('/auth/options', { signal })
  if (!options.ok) throw new ApiError(options.status, '로그인 설정을 불러오지 못했습니다.')

  const { loginPath } = await options.json() as Options
  if (!loginPath) return { loginPath, member: null }

  const response = await apiFetch('/me', { signal })
  if (response.status === 401) return { loginPath, member: null }
  if (!response.ok) throw new ApiError(response.status, '계정 정보를 불러오지 못했습니다.')
  return { loginPath, member: await response.json() as Member }
}

export async function getAdminAccessStatus(signal?: AbortSignal): Promise<number> {
  const response = await apiFetch('/admin/access', { signal })
  return response.status
}

export async function logOut() {
  const response = await apiFetch('/auth/logout', { method: 'POST', csrf: true })
  if (!response.ok) throw new ApiError(response.status, '로그아웃하지 못했습니다.')
}
