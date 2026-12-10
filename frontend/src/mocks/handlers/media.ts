import { http, HttpResponse } from 'msw'
import type { JobDetail, JobStatus, Transfer } from '@/media/api'
import { currentMember } from '../session'
import { createSamplePly } from '../samplePly'
import { sampleCollision } from '../sampleCollision'
import { samplePhotoBytes } from '../samplePhotos'
import { hasValidCsrf } from './auth'

// contracts/README.md의 "영상·PLY 전송" 중 브라우저 API를 따른다.
// Worker 처리는 저장 확인 뒤 경과 시간으로 흉내 낸다.
export const storageOrigin = 'https://mock-storage.bangpick.invalid'
const queuedMs = 3_000
const processingMs = 8_000
const maxSourceBytes = 512 * 1024 * 1024
const sourceTypes = new Set(['video/mp4', 'video/quicktime', 'video/webm'])

type MockJob = {
  jobId: string; owner: string; listingId: string | null; uploaded: boolean; confirmedAt: number | null; createdAt: string
}
const jobs = new Map<string, MockJob>()
let samplePly: Uint8Array | null = null
/** 매물 사진 객체(키: 매물 ID/파일 이름). ownerListings.ts가 크기 확인과 삭제에 쓴다. */
export const photoObjects = new Map<string, { bytes: Uint8Array; type: string }>()

/** 매물 mock(ownerListings.ts)이 등록한다. 작업에 매물을 붙일 수 있는지 확인하고, 안 되면 상태 코드를 준다. */
let canUploadTo: ((listingId: string, owner: string) => true | number) | null = null
export function setUploadCheck(check: typeof canUploadTo) { canUploadTo = check }

/** 매물에 연결된 작업을 최신순으로 돌려준다. */
export function jobsOfListing(listingId: string): MockJob[] {
  return [...jobs.values()].filter(job => job.listingId === listingId).reverse()
}

function ownerOf(request: Request): string | null {
  if (request.headers.get('Authorization')?.startsWith('Bearer ')) return 'dev-token'
  return currentMember()?.id ?? null
}

export function statusOf(job: MockJob): JobStatus {
  if (job.confirmedAt === null) return 'UPLOADING'
  const elapsed = Date.now() - job.confirmedAt
  if (elapsed < queuedMs) return 'QUEUED'
  if (elapsed < processingMs) return 'PROCESSING'
  return 'RESULT_READY'
}

function transfer(path: string, method: Transfer['method'], sizeBytes: number): Transfer {
  const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString()
  return { url: `${storageOrigin}/${path}`, method, expiresAt, sizeBytes }
}

/** 인증·소유권 확인. 실패하면 응답을, 통과하면 작업을 반환한다. */
function authorize(request: Request, jobId?: string): Response | { owner: string; job?: MockJob } {
  const usesSession = !request.headers.has('Authorization')
  if (usesSession && request.method === 'POST' && !hasValidCsrf(request)) {
    return new HttpResponse(null, { status: currentMember() ? 403 : 401 })
  }
  const owner = ownerOf(request)
  if (!owner) return new HttpResponse(null, { status: 401 })
  if (jobId === undefined) return { owner }
  const job = jobs.get(jobId)
  if (!job || job.owner !== owner) return new HttpResponse(null, { status: 404 })
  return { owner, job }
}

export const mediaHandlers = [
  http.post('/api/media/jobs', async ({ request }) => {
    const auth = authorize(request)
    if (auth instanceof Response) return auth
    const { contentType, sizeBytes, listingId } =
      await request.json() as { contentType?: string; sizeBytes?: number; listingId?: string }
    if (!contentType || !sourceTypes.has(contentType) || !Number.isSafeInteger(sizeBytes)
      || sizeBytes! <= 0 || sizeBytes! > maxSourceBytes) {
      return new HttpResponse(null, { status: 400 })
    }
    if (listingId !== undefined) {
      const allowed = canUploadTo?.(listingId, auth.owner)
      if (allowed !== true) return new HttpResponse(null, { status: allowed ?? 404 })
    }
    const jobId = crypto.randomUUID()
    jobs.set(jobId, {
      jobId, owner: auth.owner, listingId: listingId ?? null, uploaded: false, confirmedAt: null,
      createdAt: new Date().toISOString(),
    })
    return HttpResponse.json({ jobId, transfer: transfer(`inputs/${jobId}/source`, 'PUT', sizeBytes!) })
  }),

  http.post('/api/media/jobs/:jobId/input-complete', ({ request, params }) => {
    const auth = authorize(request, String(params.jobId))
    if (auth instanceof Response) return auth
    const job = auth.job!
    if (!job.uploaded) return new HttpResponse(null, { status: 409 })
    job.confirmedAt ??= Date.now()
    return HttpResponse.json({ jobId: job.jobId, status: statusOf(job) })
  }),

  http.get('/api/media/jobs/:jobId', ({ request, params }) => {
    const auth = authorize(request, String(params.jobId))
    if (auth instanceof Response) return auth
    const job = auth.job!
    const status = statusOf(job)
    const detail: JobDetail = {
      jobId: job.jobId,
      status,
      errorCode: null,
      attemptCount: status === 'PROCESSING' || status === 'RESULT_READY' ? 1 : 0,
      retryAvailableAt: null,
    }
    return HttpResponse.json(detail)
  }),

  // 미리보기는 기존 transfer 형식에 충돌 GLB(collision)와 메타데이터(metadata)를 더해 돌려준다. mock 결과는 메타데이터가 없다.
  http.post('/api/media/jobs/:jobId/preview', async ({ request, params }) => {
    const auth = authorize(request, String(params.jobId))
    if (auth instanceof Response) return auth
    const job = auth.job!
    if (statusOf(job) !== 'RESULT_READY') return new HttpResponse(null, { status: 409 })
    samplePly ??= createSamplePly()
    const glb = await sampleCollision()
    return HttpResponse.json({
      ...transfer(`outputs/${job.jobId}/mock/room.ply`, 'GET', samplePly.byteLength),
      collision: transfer(`outputs/${job.jobId}/mock/room.collision.glb`, 'GET', glb.byteLength),
      metadata: null,
    })
  }),

  http.get(`${storageOrigin}/outputs/:jobId/mock/room.collision.glb`, async () => {
    const glb = await sampleCollision()
    return new HttpResponse(glb.slice().buffer, {
      headers: { 'Content-Type': 'model/gltf-binary', 'Content-Length': String(glb.byteLength) },
    })
  }),

  // 브라우저가 임시 URL로 직접 보내는 스토리지 요청
  http.put(`${storageOrigin}/inputs/:jobId/source`, ({ params }) => {
    const job = jobs.get(String(params.jobId))
    if (!job) return new HttpResponse(null, { status: 404 })
    job.uploaded = true
    return new HttpResponse(null, { status: 200 })
  }),

  // 매물 사진: 올린 바이트를 그대로 돌려준다. 새로고침하면 사라진다.
  http.put(`${storageOrigin}/photos/:listingId/:file`, async ({ request, params }) => {
    photoObjects.set(`${params.listingId}/${params.file}`, {
      bytes: new Uint8Array(await request.arrayBuffer()), type: request.headers.get('Content-Type') ?? 'image/jpeg',
    })
    return new HttpResponse(null, { status: 200 })
  }),

  // 올린 사진이 없으면 mock 매물의 예시 사진(samplePhotos.ts)을 찾는다.
  http.get(`${storageOrigin}/photos/:listingId/:file`, async ({ params }) => {
    const object = photoObjects.get(`${params.listingId}/${params.file}`)
    if (object) return new HttpResponse(object.bytes.slice().buffer, { headers: { 'Content-Type': object.type } })
    const sample = samplePhotoBytes(String(params.listingId), String(params.file))
    if (!sample) return new HttpResponse(null, { status: 404 })
    return new HttpResponse((await sample).slice().buffer, { headers: { 'Content-Type': 'image/jpeg' } })
  }),

  http.get(`${storageOrigin}/outputs/:jobId/mock/room.ply`, () => {
    samplePly ??= createSamplePly()
    return new HttpResponse(samplePly.slice().buffer, {
      headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(samplePly.byteLength) },
    })
  }),
]
