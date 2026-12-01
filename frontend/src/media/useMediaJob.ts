import { useQuery } from '@tanstack/react-query'
import { getMediaJob, type JobStatus } from './api'

const pollingStatuses: ReadonlySet<JobStatus> = new Set(['QUEUED', 'PROCESSING'])
const pollingIntervalMs = 5_000

export const mediaJobQueryKey = (jobId: string) => ['media-job', jobId] as const

/** 작업 상태를 조회하고, 대기·처리 중이면 주기적으로 다시 조회한다. */
export function useMediaJob(jobId: string | null, token: string | null = null) {
  return useQuery({
    queryKey: mediaJobQueryKey(jobId ?? ''),
    queryFn: ({ signal }) => getMediaJob(token, jobId!, signal),
    enabled: jobId !== null,
    refetchInterval: query => {
      const status = query.state.data?.status
      return status && pollingStatuses.has(status) ? pollingIntervalMs : false
    },
  })
}
