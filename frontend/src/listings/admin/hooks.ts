import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError } from '@/lib/api/client'
import { getAdminListings, hideListing, unhideListing, type AdminListingStatus } from './api'

export const adminKeys = {
  all: ['admin-listings'] as const,
  list: (status: AdminListingStatus | undefined) => ['admin-listings', status ?? 'ALL'] as const,
}

export function useAdminListings(status: AdminListingStatus | undefined) {
  return useQuery({
    queryKey: adminKeys.list(status),
    queryFn: ({ signal }) => getAdminListings(status, signal),
  })
}

/** 다른 관리자·등록자가 먼저 상태를 바꿨다는 뜻이라 목록을 다시 읽어야 하는 오류. */
export const isStale = (error: Error | null) => error instanceof ApiError && (error.status === 404 || error.status === 409)

/**
 * 숨김·해제 뒤 다시 읽을 캐시. 관리자 목록은 다시 읽을 때까지 기다려(돌려준 Promise) 그동안 버튼을 막는다.
 * 관리자가 자기 매물을 바꿨을 수도 있으므로 등록자 화면과 방문자 화면 캐시도 다시 읽게 한다.
 */
function useRefresh() {
  const queryClient = useQueryClient()
  return (listingId: string) => {
    void queryClient.invalidateQueries({ queryKey: ['public-listings'] })
    void queryClient.invalidateQueries({ queryKey: ['public-listing', listingId] })
    void queryClient.invalidateQueries({ queryKey: ['owner-listings'] })
    void queryClient.invalidateQueries({ queryKey: ['owner-listing', listingId] })
    return queryClient.invalidateQueries({ queryKey: adminKeys.all })
  }
}

/** 입력 오류(400)는 다시 읽을 필요가 없다. 충돌·삭제(409·404)는 최신 상태를 보여 주려고 다시 읽는다. */
export function useHideListing() {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: ({ listingId, reason }: { listingId: string; reason: string }) => hideListing(listingId, reason),
    onSuccess: (_data, { listingId }) => refresh(listingId),
    onError: (error, { listingId }) => { if (isStale(error)) void refresh(listingId) },
  })
}

export function useUnhideListing() {
  const refresh = useRefresh()
  return useMutation({
    mutationFn: (listingId: string) => unhideListing(listingId),
    onSuccess: (_data, listingId) => refresh(listingId),
    onError: (error, listingId) => { if (isStale(error)) void refresh(listingId) },
  })
}
