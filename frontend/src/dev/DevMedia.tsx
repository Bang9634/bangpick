import { lazy, Suspense, useState } from 'react'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { confirmVideoUpload, previewFiles, requestResultPreview, type SceneFiles, uploadSourceVideo } from '@/media/api'
import { useMediaJob } from '@/media/useMediaJob'
import { DEV_HOME } from './navigation'

const TourViewer = lazy(() => import('@/viewer/TourViewer'))

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : '요청에 실패했습니다.'
}

export function DevMedia() {
  const [token, setToken] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [jobId, setJobId] = useState<string | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<SceneFiles | null>(null)
  // 빈 값이면 회원 세션, 값이 있으면 로그인을 끈 로컬 환경의 개발 토큰을 쓴다.
  const auth = token.trim() || null
  const job = useMediaJob(confirmed ? jobId : null, auth)

  async function run(label: string, action: () => Promise<void>) {
    setBusy(label)
    setError('')
    try {
      await action()
    } catch (error) {
      setError(messageOf(error))
    } finally {
      setBusy('')
    }
  }

  const upload = () => run('업로드 중…', async () => {
    setJobId(null)
    setConfirmed(false)
    setPreview(null)
    setJobId(await uploadSourceVideo(auth, file!))
  })
  const confirm = () => run('저장 확인 중…', async () => {
    await confirmVideoUpload(auth, jobId!)
    setConfirmed(true)
  })
  const loadPreview = () => run('미리보기 URL 발급 중…', async () => {
    setPreview(previewFiles(await requestResultPreview(auth, jobId!)))
  })

  const status = job.data
  return (
    <>
      <nav aria-label="개발 페이지">
        <Link to={DEV_HOME}>개발 테스트 목록</Link>
      </nav>
      <h1>영상 전송·미리보기 테스트</h1>
      <section aria-labelledby="media-upload">
        <h2 id="media-upload">1. 영상 업로드</h2>
        <label className="block text-sm">
          개발 토큰 (선택)
          <input className="mt-1 block w-full rounded-md border px-2 py-1" type="password"
            autoComplete="off" value={token} onChange={event => setToken(event.target.value)} />
        </label>
        <input className="mt-3 block text-sm" type="file" accept="video/mp4,video/quicktime,video/webm"
          onChange={event => setFile(event.target.files?.[0] ?? null)} />
        <div className="dev-actions">
          <Button variant="outline" onClick={upload} disabled={!file || busy !== ''}>업로드</Button>
          <Button variant="outline" onClick={confirm} disabled={!jobId || confirmed || busy !== ''}>
            저장 확인
          </Button>
        </div>
        {jobId && <p>작업 ID: <code>{jobId}</code></p>}
      </section>
      <section aria-labelledby="media-status">
        <h2 id="media-status">2. 작업 상태</h2>
        <p role="status">
          {!confirmed && '저장 확인 후 조회합니다.'}
          {job.isFetching && !status && '조회 중…'}
          {status && `${status.status} · 점유 ${status.attemptCount}회`}
          {status?.errorCode && ` · 마지막 실패 ${status.errorCode}`}
          {job.error && messageOf(job.error)}
        </p>
        <div className="dev-actions">
          {job.error && (
            <Button variant="outline" onClick={() => void job.refetch()} disabled={job.isFetching}>
              다시 조회
            </Button>
          )}
          <Button variant="outline" onClick={loadPreview}
            disabled={status?.status !== 'RESULT_READY' || busy !== ''}>미리보기</Button>
        </div>
      </section>
      <p role="status">{busy}</p>
      {error && <p role="alert">{error}</p>}
      {preview && (
        <Suspense fallback={<p>뷰어를 불러오는 중…</p>}>
          <TourViewer key={preview.ply.url} ply={preview.ply} collision={preview.collision} ariaLabel="PLY 결과 미리보기" />
        </Suspense>
      )}
    </>
  )
}
