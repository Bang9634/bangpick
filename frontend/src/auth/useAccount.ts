import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { type Account, loadAccount, logOut } from './api'

export const accountQueryKey = ['account'] as const

function errorMessage(error: Error | null, fallback: string) {
  return error ? error.message || fallback : ''
}

export function useAccount() {
  const queryClient = useQueryClient()
  const [loginFailed, setLoginFailed] = useState(
    () => new URLSearchParams(window.location.search).get('login') === 'failed',
  )
  const query = useQuery({
    queryKey: accountQueryKey,
    queryFn: ({ signal }) => loadAccount(signal),
  })
  const logoutMutation = useMutation({
    mutationFn: logOut,
    onSuccess: () => queryClient.setQueryData<Account>(
      accountQueryKey, current => current && { ...current, member: null },
    ),
  })

  function refresh() {
    setLoginFailed(false)
    logoutMutation.reset()
    void query.refetch()
  }

  const error = errorMessage(logoutMutation.error, '로그아웃하지 못했습니다.')
    || errorMessage(query.error, '계정 정보를 불러오지 못했습니다.')
    || (loginFailed ? 'Google 로그인에 실패했습니다. 다시 시도하세요.' : '')

  return {
    // 조회에 실패하면 이전 계정 정보를 계속 보여 주지 않는다.
    account: query.isError ? null : query.data ?? null,
    error,
    loading: query.isFetching,
    loggingOut: logoutMutation.isPending,
    refresh,
    logout: () => logoutMutation.mutate(),
  }
}
