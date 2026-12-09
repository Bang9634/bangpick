import { http, HttpResponse } from 'msw'
import type { PublicListingDetail } from '@/listings/api'
import type { EditableListing, ListingJob, OwnerListing, Tour } from '@/listings/owner/api'
import { currentMember } from '../session'
import { hasValidCsrf } from './auth'
import { jobsOfListing, setUploadCheck, statusOf } from './media'

// contracts/README.md의 "매물과 투어 공개" 중 등록자 API를 흉내 낸다. 새로고침하면 초기화된다.
// 투어 버전은 매물에 연결된 작업이 RESULT_READY가 되면 처음 조회할 때 PENDING으로 만든다.
type Stored = OwnerListing & { owner: string }
const listings = new Map<string, Stored>()
const tours = new Map<string, Tour & { listingId: string }>()
const noStore = { 'Cache-Control': 'no-store' }
const editable = new Set(['title', 'description', 'address', 'regionName', 'latitude', 'longitude', 'depositWon',
  'monthlyRentWon', 'areaM2', 'roomType'])
const roomTypes = new Set(['ONE_ROOM', 'TWO_ROOM', 'OFFICETEL', 'OTHER'])

const status = (code: number) => new HttpResponse(null, { status: code })
const json = (body: object) => HttpResponse.json(body, { headers: noStore })
const view = ({ owner: _owner, ...listing }: Stored): OwnerListing => listing
const now = () => new Date().toISOString()

/** 세션·CSRF·소유권 확인. 통과하면 회원 ID와 (있으면) 매물을 돌려준다. */
function authorize(request: Request, listingId?: string): Response | { owner: string; listing?: Stored } {
  const member = currentMember()
  const changes = request.method !== 'GET'
  if (changes && !hasValidCsrf(request)) return status(403)
  if (!member) return status(changes ? 403 : 401)
  if (listingId === undefined) return { owner: member.id }
  const listing = listings.get(listingId)
  if (!listing || listing.owner !== member.id) return status(404)
  return { owner: member.id, listing }
}

function syncTours(listingId: string): (Tour & { listingId: string })[] {
  for (const job of jobsOfListing(listingId)) {
    if (statusOf(job) !== 'RESULT_READY' || [...tours.values()].some(t => t.jobId === job.jobId)) continue
    const tourId = crypto.randomUUID()
    tours.set(tourId, {
      tourId, listingId, jobId: job.jobId, reviewStatus: 'PENDING', createdAt: now(),
      reviewedAt: null, approvedAt: null, published: false,
    })
  }
  return [...tours.values()].filter(t => t.listingId === listingId).reverse()
}

function tourView(tour: Tour & { listingId: string }): Tour {
  const { listingId, ...rest } = tour
  return { ...rest, published: listings.get(listingId)?.publishedTourId === tour.tourId }
}

function validField(field: string, value: unknown): boolean {
  if (value === null) return field !== 'title'
  switch (field) {
    case 'title': return typeof value === 'string' && value.trim().length >= 1 && value.trim().length <= 100
    case 'description': return typeof value === 'string' && value.length <= 2000
    case 'address': return typeof value === 'string' && value.length <= 200
    case 'regionName': return typeof value === 'string' && value.length <= 100
    case 'latitude': return typeof value === 'number' && Math.abs(value) <= 90
    case 'longitude': return typeof value === 'number' && Math.abs(value) <= 180
    case 'depositWon': case 'monthlyRentWon': return Number.isSafeInteger(value) && (value as number) >= 0
    case 'areaM2': return typeof value === 'number' && value > 0 && value <= 99999.99
    case 'roomType': return typeof value === 'string' && roomTypes.has(value)
    default: return false
  }
}

const hasPublicationFields = (l: OwnerListing) => Boolean(l.title.trim() && l.address && l.regionName
  && l.latitude !== null && l.longitude !== null && l.depositWon !== null && l.monthlyRentWon !== null)

const cell = (value: number) => Math.floor(value / 0.01) * 0.01 + 0.005

/** 방문자 mock(listings.ts)에 더할 공개 매물. 위치는 0.01° 칸 중심의 근사 좌표만 쓴다. */
export function publishedOwnerListings(): PublicListingDetail[] {
  return [...listings.values()].filter(l => l.status === 'PUBLISHED').map(l => ({
    listingId: l.listingId, title: l.title, regionName: l.regionName,
    approxLatitude: cell(l.latitude!), approxLongitude: cell(l.longitude!),
    depositWon: l.depositWon, monthlyRentWon: l.monthlyRentWon, areaM2: l.areaM2, roomType: l.roomType,
    description: l.description,
  }))
}

setUploadCheck((listingId, owner) => {
  const listing = listings.get(listingId)
  if (!listing || listing.owner !== owner) return 404
  return listing.status === 'HIDDEN' ? 409 : true
})

export const ownerListingHandlers = [
  http.post('/api/listings', async ({ request }) => {
    const auth = authorize(request)
    if (auth instanceof Response) return auth
    const { title } = await request.json() as { title?: unknown }
    if (!validField('title', title)) return status(400)
    const time = now()
    const listing: Stored = {
      owner: auth.owner, listingId: crypto.randomUUID(), status: 'DRAFT', title: (title as string).trim(),
      description: null, address: null, regionName: null, latitude: null, longitude: null, depositWon: null,
      monthlyRentWon: null, areaM2: null, roomType: null, publishedTourId: null, createdAt: time, updatedAt: time,
    }
    listings.set(listing.listingId, listing)
    return json(view(listing))
  }),

  http.get('/api/listings/mine', ({ request }) => {
    const auth = authorize(request)
    if (auth instanceof Response) return auth
    return json([...listings.values()].filter(l => l.owner === auth.owner).reverse().map(view))
  }),

  http.get('/api/listings/:listingId', ({ request, params }) => {
    const auth = authorize(request, String(params.listingId))
    return auth instanceof Response ? auth : json(view(auth.listing!))
  }),

  http.patch('/api/listings/:listingId', async ({ request, params }) => {
    const auth = authorize(request, String(params.listingId))
    if (auth instanceof Response) return auth
    const listing = auth.listing!
    if (listing.status === 'HIDDEN') return status(409)
    const body = await request.json() as Record<string, unknown>
    if (!body || typeof body !== 'object') return status(400)
    if (Object.entries(body).some(([field, value]) => !editable.has(field) || !validField(field, value))) return status(400)
    if (('latitude' in body) !== ('longitude' in body)) return status(400)
    const next: Stored = { ...listing, ...(body as Partial<EditableListing>), updatedAt: now() }
    if (typeof body.title === 'string') next.title = body.title.trim()
    if (next.status === 'PUBLISHED' && !hasPublicationFields(next)) return status(409)
    listings.set(next.listingId, next)
    return json(view(next))
  }),

  http.get('/api/listings/:listingId/jobs', ({ request, params }) => {
    const auth = authorize(request, String(params.listingId))
    if (auth instanceof Response) return auth
    const result: ListingJob[] = jobsOfListing(auth.listing!.listingId).map(job => {
      const jobStatus = statusOf(job)
      return {
        jobId: job.jobId, status: jobStatus, errorCode: null,
        attemptCount: jobStatus === 'PROCESSING' || jobStatus === 'RESULT_READY' ? 1 : 0, createdAt: job.createdAt,
      }
    })
    return json(result)
  }),

  http.get('/api/listings/:listingId/tours', ({ request, params }) => {
    const auth = authorize(request, String(params.listingId))
    if (auth instanceof Response) return auth
    return json(syncTours(auth.listing!.listingId).map(tourView))
  }),

  http.post('/api/listings/:listingId/tours/:tourId/:decision', ({ request, params }) => {
    const auth = authorize(request, String(params.listingId))
    if (auth instanceof Response) return auth
    const listing = auth.listing!
    const tour = tours.get(String(params.tourId))
    if (!tour || tour.listingId !== listing.listingId) return status(404)
    if (listing.status === 'HIDDEN') return status(409)
    const target = params.decision === 'approve' ? 'APPROVED' : params.decision === 'reject' ? 'REJECTED' : null
    if (!target) return status(404)
    if (tour.reviewStatus === target) return json(tourView(tour))
    if (target === 'APPROVED' && tour.reviewStatus === 'REJECTED') return status(409)
    if (target === 'REJECTED' && listing.publishedTourId === tour.tourId) return status(409)
    const time = now()
    Object.assign(tour, { reviewStatus: target, reviewedAt: time, approvedAt: target === 'APPROVED' ? tour.approvedAt ?? time : tour.approvedAt })
    return json(tourView(tour))
  }),

  http.post('/api/listings/:listingId/publish', async ({ request, params }) => {
    const auth = authorize(request, String(params.listingId))
    if (auth instanceof Response) return auth
    const listing = auth.listing!
    if (listing.status === 'HIDDEN') return status(409)
    const { tourId } = await request.json() as { tourId?: string }
    if (!tourId) return status(400)
    const tour = tours.get(tourId)
    if (!tour || tour.listingId !== listing.listingId || tour.reviewStatus !== 'APPROVED') return status(409)
    if (!hasPublicationFields(listing)) return status(409)
    Object.assign(listing, { status: 'PUBLISHED', publishedTourId: tourId, updatedAt: now() })
    return json(view(listing))
  }),

  http.post('/api/listings/:listingId/unpublish', ({ request, params }) => {
    const auth = authorize(request, String(params.listingId))
    if (auth instanceof Response) return auth
    const listing = auth.listing!
    if (listing.status === 'HIDDEN') return status(409)
    Object.assign(listing, { status: 'DRAFT', publishedTourId: null, updatedAt: now() })
    return json(view(listing))
  }),
]
