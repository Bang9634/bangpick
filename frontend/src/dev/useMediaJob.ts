import { useEffect, useState } from 'react'
import { getMediaJob, MediaRequestError, type JobDetail } from '../media/api'

const pollIntervalMs = 5_000

export function useMediaJob(jobId: string | null, token: string | null) {
  const [job, setJob] = useState<JobDetail | null>(null)
  const [error, setError] = useState('')
  const [refreshCount, setRefreshCount] = useState(0)

  useEffect(() => {
    if (!jobId) return
    const request = new AbortController()
    let timer: number | undefined

    async function poll(id: string) {
      let retry = false
      try {
        const result = await getMediaJob(token, id, AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]))
        if (request.signal.aborted) return
        setJob(result)
        setError('')
        retry = result.status === 'QUEUED' || result.status === 'PROCESSING'
      } catch (failure) {
        if (request.signal.aborted) return
        setJob(null)
        setError(failure instanceof MediaRequestError ? failure.message : '작업 상태를 가져오지 못했습니다.')
        retry = !(failure instanceof MediaRequestError) || failure.status >= 500
      }
      if (retry) timer = window.setTimeout(() => void poll(id), pollIntervalMs)
    }

    void poll(jobId)
    return () => {
      request.abort()
      window.clearTimeout(timer)
    }
  }, [jobId, token, refreshCount])

  function refresh() {
    setJob(null)
    setError('')
    setRefreshCount(count => count + 1)
  }

  return { job, error, refresh }
}
