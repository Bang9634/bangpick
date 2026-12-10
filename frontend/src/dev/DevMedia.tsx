import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { AccountControls } from '@/auth/AccountControls'
import { useAccount } from '@/auth/useAccount'
import { Button } from '@/components/ui/button'
import {
  confirmVideoUpload, MAX_SOURCE_BYTES, previewFiles, requestResultPreview, uploadSourceVideo,
  type JobStatus, type SceneFiles,
} from '@/media/api'
import { useMediaJob } from '@/media/useMediaJob'
import { DEV_HOME, rememberAuthReturn } from './navigation'

const TourViewer = lazy(() => import('@/viewer/TourViewer'))

const statusText: Record<JobStatus, string> = {
  UPLOADING: '영상 저장 확인 대기',
  QUEUED: '처리 대기 중',
  PROCESSING: '3D 재구성 중',
  RESULT_READY: '결과 준비 완료',
  FAILED: '처리 실패',
}

const failureText: Partial<Record<string, string>> = {
  INPUT_DOWNLOAD_FAILED: '원본 영상을 내려받지 못했습니다.',
  PROCESSING_FAILED: '3D 재구성에 실패했습니다.',
  INSUFFICIENT_REGISTERED_IMAGES: '재구성에 사용할 수 있는 프레임이 부족합니다.',
  LEASE_EXPIRED: 'Worker의 작업 점유가 만료됐습니다.',
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : '요청에 실패했습니다.'
}

type Selection = { id: string; checkStatus: boolean; version: number }

function JobPanel({ selection, token, busy, onConfirm }: {
  selection: Selection
  token: string | null
  busy: boolean
  onConfirm: () => void
}) {
  const { id, checkStatus } = selection
  const query = useMediaJob(checkStatus ? id : null, token)
  const job = query.isError ? undefined : query.data
  const previewRequest = useRef<AbortController | null>(null)
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [preview, setPreview] = useState<SceneFiles | null>(null)
  const [previewError, setPreviewError] = useState('')

  useEffect(() => () => previewRequest.current?.abort(), [])

  async function openPreview() {
    if (previewRequest.current) return
    const request = new AbortController()
    previewRequest.current = request
    setLoadingPreview(true)
    setPreviewError('')
    setPreview(null)
    try {
      const transfer = await requestResultPreview(token, id, request.signal)
      if (!request.signal.aborted) setPreview(previewFiles(transfer))
    } catch (failure) {
      if (!request.signal.aborted) setPreviewError(messageOf(failure))
    } finally {
      previewRequest.current = null
      if (!request.signal.aborted) setLoadingPreview(false)
    }
  }

  return (
    <section aria-labelledby="media-status">
      <h2 id="media-status">작업 상태</h2>
      <p className="dev-job-id">작업 ID <code>{id}</code></p>
      <p role="status">
        {job && statusText[job.status]}
        {!checkStatus && statusText.UPLOADING}
        {checkStatus && !job && query.isFetching && '작업 조회 중…'}
        {job && ` · 처리 시도 ${job.attemptCount}회`}
      </p>
      {job?.errorCode && <p>{failureText[job.errorCode] ?? job.errorCode}</p>}
      {job?.retryAvailableAt && (
        <p>재시도 가능 시각 <time dateTime={job.retryAvailableAt}>
          {new Date(job.retryAvailableAt).toLocaleString('ko-KR')}
        </time></p>
      )}
      {query.error && <p role="alert">{messageOf(query.error)}</p>}
      <div className="dev-actions">
        {(!checkStatus || job?.status === 'UPLOADING') && (
          <Button type="button" variant="outline" onClick={onConfirm} disabled={busy}>저장 확인</Button>
        )}
        {checkStatus && (
          <Button type="button" variant="outline" disabled={busy || loadingPreview || query.isFetching} onClick={() => {
            setPreview(null)
            setPreviewError('')
            void query.refetch()
          }}>다시 조회</Button>
        )}
        {job?.status === 'RESULT_READY' && (
          <Button type="button" variant="outline" onClick={() => void openPreview()} disabled={busy || loadingPreview}>
            {preview ? '다시 미리보기' : 'PLY 미리보기'}
          </Button>
        )}
      </div>
      {loadingPreview && <p role="status">미리보기 요청 중…</p>}
      {previewError && <p role="alert">{previewError}</p>}
      {preview && job?.status === 'RESULT_READY' && (
        <div className="dev-media-preview">
          <Suspense fallback={<p role="status">뷰어를 불러오는 중…</p>}>
            <TourViewer ply={preview.ply} collision={preview.collision} metadata={preview.metadata} ariaLabel="PLY 결과 미리보기" />
          </Suspense>
        </div>
      )}
    </section>
  )
}

function MediaWorkspace({ developmentLogin }: { developmentLogin: boolean }) {
  const [token, setToken] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [lookupId, setLookupId] = useState('')
  const [selection, setSelection] = useState<Selection | null>(null)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const activeRequest = useRef<AbortController | null>(null)
  const auth = developmentLogin ? token.trim() || null : null
  const canAccess = !developmentLogin || auth !== null

  useEffect(() => () => activeRequest.current?.abort(), [])

  async function run(label: string, action: (signal: AbortSignal) => Promise<void>) {
    if (activeRequest.current) return
    const request = new AbortController()
    activeRequest.current = request
    setProgress(label)
    setError('')
    try {
      await action(request.signal)
    } catch (failure) {
      if (!request.signal.aborted) setError(messageOf(failure))
    } finally {
      activeRequest.current = null
      if (!request.signal.aborted) setProgress('')
    }
  }

  function selectJob(id: string, checkStatus: boolean) {
    setSelection(current => ({ id, checkStatus, version: (current?.version ?? 0) + 1 }))
  }

  async function confirm(id: string, signal: AbortSignal) {
    await confirmVideoUpload(auth, id, signal)
    if (!signal.aborted) selectJob(id, true)
  }

  function submitVideo(video: File) {
    if (video.size > MAX_SOURCE_BYTES) {
      setError('영상 파일은 512 MiB를 초과할 수 없습니다.')
      return
    }
    void run('영상 업로드 중…', async signal => {
      setSelection(null)
      const id = await uploadSourceVideo(auth, video, signal)
      if (signal.aborted) return
      selectJob(id, false)
    })
  }

  return (
    <>
      <section aria-labelledby="media-upload">
        <h2 id="media-upload">영상 등록</h2>
        {developmentLogin && (
          <label className="dev-media-field">
            개발 토큰
            <input type="password" autoComplete="off" value={token} disabled={!!progress}
              onChange={event => {
                setToken(event.target.value)
                setSelection(null)
                setError('')
              }} />
          </label>
        )}
        <form onSubmit={event => {
          event.preventDefault()
          if (canAccess && file) submitVideo(file)
        }}>
          <label className="dev-media-field">
            영상 파일 <small>MP4, MOV, WebM · 최대 512 MiB</small>
            <input type="file" accept=".mp4,.mov,.webm,video/mp4,video/quicktime,video/webm"
              required disabled={!!progress} onChange={event => setFile(event.target.files?.[0] ?? null)} />
          </label>
          <div className="dev-actions">
            <Button type="submit" variant="outline" disabled={!canAccess || !file || !!progress}>영상 업로드</Button>
          </div>
        </form>
        {progress && <p role="status">{progress}</p>}
        {error && <p role="alert">{error}</p>}
      </section>

      <section aria-labelledby="media-lookup">
        <h2 id="media-lookup">기존 작업 조회</h2>
        <form onSubmit={event => {
          event.preventDefault()
          if (!canAccess || !lookupId.trim() || progress) return
          setError('')
          selectJob(lookupId.trim(), true)
        }}>
          <label className="dev-media-field">
            조회할 작업 ID
            <input value={lookupId} onChange={event => setLookupId(event.target.value)} required />
          </label>
          <div className="dev-actions">
            <Button type="submit" variant="outline" disabled={!canAccess || !lookupId.trim() || !!progress}>작업 조회</Button>
          </div>
        </form>
      </section>

      {selection && (
        <JobPanel key={`${selection.id}:${selection.version}`} selection={selection} token={auth} busy={!!progress}
          onConfirm={() => void run('영상 저장 확인 중…', signal => confirm(selection.id, signal))} />
      )}
    </>
  )
}

export function DevMedia() {
  const session = useAccount()
  const { account, loading, loggingOut } = session
  const developmentLogin = account?.loginPath === null

  return (
    <>
      <nav aria-label="개발 페이지"><Link to={DEV_HOME}>개발 테스트 목록</Link></nav>
      <h1>영상 전송·미리보기 테스트</h1>
      <div className="dev-actions">
        <AccountControls session={session} onLogin={rememberAuthReturn} />
        {loading && <p role="status">계정 확인 중…</p>}
        {!loading && !account && (
          <Button type="button" variant="outline" onClick={session.refresh}>계정 다시 확인</Button>
        )}
      </div>
      {!loading && !loggingOut && (developmentLogin || account?.member) && (
        <MediaWorkspace key={account?.member?.id ?? 'development'} developmentLogin={developmentLogin} />
      )}
    </>
  )
}
