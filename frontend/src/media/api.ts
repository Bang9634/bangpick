import { apiJson, type ApiRequest } from '@/lib/api/client'

export type Transfer = { url: string; method: 'GET' | 'PUT'; expiresAt: string; sizeBytes: number }
export type JobStatus = 'UPLOADING' | 'QUEUED' | 'PROCESSING' | 'RESULT_READY' | 'FAILED'
export type Job = { jobId: string; status: JobStatus }
/** 원본 영상 최대 크기(계약: 512 MiB). 백엔드도 URL 발급 때 다시 검사한다. */
export const MAX_SOURCE_BYTES = 512 * 1024 * 1024
export type JobErrorCode =
  | 'INPUT_DOWNLOAD_FAILED' | 'PROCESSING_FAILED' | 'INSUFFICIENT_REGISTERED_IMAGES' | 'LEASE_EXPIRED'
/** GET /api/media/jobs/{jobId} 응답. 다른 응답은 Job 형식만 반환한다. */
export type JobDetail = Job & {
  errorCode: string | null
  attemptCount: number
  retryAvailableAt: string | null
}
type Started = { jobId: string; transfer: Transfer }
type MediaRequest = Pick<ApiRequest, 'method' | 'payload' | 'signal'>

// token이 null이면 회원 세션을, 문자열이면 로컬 개발 토큰을 사용한다.
function requestMedia<T>(token: string | null, path: string, request: MediaRequest = {}): Promise<T> {
  const isPost = request.method === 'POST'
  return apiJson<T>(`/media/jobs${path}`, {
    ...request,
    headers: token !== null ? { Authorization: `Bearer ${token.trim()}` } : {},
    csrf: token === null && isPost,
  }, {
    400: '입력 형식 또는 파일 크기를 확인하세요.',
    401: token === null ? '다시 로그인하세요.' : '개발 접근 토큰을 확인하세요.',
    404: '작업을 찾을 수 없거나 백엔드의 파일 전송 기능이 꺼져 있습니다.',
    409: '작업 상태나 업로드된 파일을 확인하세요. 업로드가 만료됐다면 다시 시작하세요.',
    502: '스토리지 요청에 실패했습니다. 백엔드의 OCI 설정과 권한을 확인하세요.',
    fallback: '백엔드 요청에 실패했습니다.',
  })
}

function videoContentType(file: File): string {
  if (file.type) return file.type
  const name = file.name.toLowerCase()
  if (name.endsWith('.mp4')) return 'video/mp4'
  if (name.endsWith('.mov')) return 'video/quicktime'
  if (name.endsWith('.webm')) return 'video/webm'
  throw new Error('MP4, MOV 또는 WebM 영상을 선택하세요.')
}

// 저장 확인만 실패했을 때 영상을 다시 보내지 않고 확인 요청만 재시도할 수 있다.
// listingId를 주면 등록자 본인 매물의 작업으로 만든다(회원 세션 전용).
export async function uploadSourceVideo(token: string | null, file: File, signal?: AbortSignal,
  listingId?: string): Promise<string> {
  const { jobId, transfer } = await requestMedia<Started>(token, '', {
    method: 'POST',
    payload: { sizeBytes: file.size, contentType: videoContentType(file), ...(listingId ? { listingId } : {}) },
    signal,
  })
  await objectTransfer(transfer, 'PUT', file, signal)
  return jobId
}

export function confirmVideoUpload(token: string | null, jobId: string, signal?: AbortSignal): Promise<Job> {
  return requestMedia(token, `/${encodeURIComponent(jobId)}/input-complete`, { method: 'POST', signal })
}

export function getMediaJob(token: string | null, jobId: string, signal?: AbortSignal): Promise<JobDetail> {
  return requestMedia(token, `/${encodeURIComponent(jobId)}`, { signal })
}

/**
 * 미리보기 응답. 기존 transfer 형식에 충돌 데이터 GLB(collision)와 장면 메타데이터 JSON(metadata) 읽기 정보를 더한다.
 * 없으면 null이다. metadata가 없는 이전 백엔드 응답도 받을 수 있게 선택 필드로 둔다.
 */
export type Preview = Transfer & { collision: Transfer | null; metadata?: Transfer | null }

/** 뷰어에 넘기는 결과 파일. PLY와, 있으면 충돌 데이터 GLB와 장면 메타데이터. */
export type SceneFiles = { ply: Transfer; collision: Transfer | null; metadata: Transfer | null }

export function previewFiles({ collision, metadata, ...ply }: Preview): SceneFiles {
  return { ply, collision: collision ?? null, metadata: metadata ?? null }
}

export function requestResultPreview(token: string | null, jobId: string, signal?: AbortSignal): Promise<Preview> {
  return requestMedia(token, `/${encodeURIComponent(jobId)}/preview`, { method: 'POST', signal })
}

export async function objectTransfer(grant: Transfer, method: Transfer['method'], body?: Blob, signal?: AbortSignal) {
  const url = new URL(grant.url)
  if (url.protocol !== 'https:' || url.username || url.password || grant.method !== method) {
    throw new Error('파일 전송 URL이 올바르지 않습니다.')
  }
  try {
    // 임시 URL이 스토리지 인증을 대신하므로 백엔드 토큰이나 쿠키를 보내지 않는다.
    const response = await fetch(url, {
      method, body, signal, credentials: 'omit', referrerPolicy: 'no-referrer',
      cache: 'no-store', redirect: 'error',
    })
    if (!response.ok) throw new Error()
    return response
  } catch {
    throw new Error('스토리지 전송에 실패했습니다. 새 URL을 발급하거나 브라우저 네트워크 설정을 확인하세요.')
  }
}
