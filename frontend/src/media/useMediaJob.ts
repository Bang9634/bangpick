import { useQuery } from '@tanstack/react-query'
import { ApiError } from '@/lib/api/client'
import { getMediaJob, type JobStatus } from './api'

const pollingStatuses: ReadonlySet<JobStatus> = new Set(['QUEUED', 'PROCESSING'])
const pollingIntervalMs = 5_000

export const mediaJobQueryKey = (jobId: string) => ['media-job', jobId] as const

/** 4xx는 다시 보내도 결과가 같으므로(권한·작업 없음 등) 자동으로 다시 조회하지 않는다. */
function isPermanentFailure(error: Error) {
  return error instanceof ApiError && error.status < 500
}

/**
 * 작업 상태를 조회하고, 대기·처리 중이면 주기적으로 다시 조회한다.
 * 첫 조회가 네트워크·서버 장애로 실패해도 같은 간격으로 계속 시도해 복구 후 이어서 조회한다.
 */
export function useMediaJob(jobId: string | null, token: string | null = null) {
  return useQuery({
    queryKey: mediaJobQueryKey(jobId ?? ''),
    queryFn: ({ signal }) => getMediaJob(token, jobId!, signal),
    enabled: jobId !== null,
    refetchInterval: query => {
      const { data, error } = query.state
      // 이전 응답(data)이 남아 있어도 4xx(세션 만료·작업 없음 등)가 나면 멈춘다.
      if (error && isPermanentFailure(error)) return false
      if (data) return pollingStatuses.has(data.status) ? pollingIntervalMs : false
      return error ? pollingIntervalMs : false
    },
  })
}
