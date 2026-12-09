import { http, HttpResponse } from 'msw'
import type { PublicListingDetail } from '@/listings/api'
import type { EditableListing, ListingJob, OwnerListing, OwnerPhoto, Tour } from '@/listings/owner/api'
import { currentMember } from '../session'
import { hasValidCsrf } from './auth'
import { jobsOfListing, photoObjects, setUploadCheck, statusOf, storageOrigin } from './media'

// contracts/README.md의 "매물과 투어 공개" 중 등록자 API를 흉내 낸다. 새로고침하면 초기화된다.
// 투어 버전은 매물에 연결된 작업이 RESULT_READY가 되면 처음 조회할 때 PENDING으로 만든다.
// 지운 매물은 DELETED로 남겨 두고 모든 응답에서 404로 다룬다(계약의 "매물 삭제").
type Stored = Omit<OwnerListing, 'status'> & { status: OwnerListing['status'] | 'DELETED'; owner: string }
type StoredPhoto = Omit<OwnerPhoto, 'transfer'> & { file: string }
const photos = new Map<string, StoredPhoto[]>()
const MAX_PHOTOS = 10
const listings = new Map<string, Stored>()
const tours = new Map<string, Tour & { listingId: string }>()
const noStore = { 'Cache-Control': 'no-store' }
// 코드 목록과 범위는 계약(결정 0011)과 같게 둔다.
const codeSets: Record<string, Set<string>> = {
  propertyType: new Set(['APARTMENT', 'VILLA', 'HOUSE', 'OFFICETEL']),
  transactionType: new Set(['SALE', 'JEONSE', 'MONTHLY', 'SHORT_TERM']),
  roomStructure: new Set(['OPEN_ONE_ROOM', 'SEPARATED_ONE_ROOM', 'DUPLEX', 'TWO_ROOM', 'THREE_PLUS_ROOM']),
  direction: new Set(['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']),
  directionBasis: new Set(['MAIN_ROOM', 'LIVING_ROOM', 'ENTRANCE']),
  heatingType: new Set(['INDIVIDUAL', 'CENTRAL', 'DISTRICT']),
  moveInType: new Set(['IMMEDIATE', 'NEGOTIABLE', 'DATE']),
}
const arraySets: Record<string, Set<string>> = {
  options: new Set(['REFRIGERATOR', 'WASHER', 'AIR_CONDITIONER', 'BED', 'WARDROBE', 'DESK', 'TV', 'INDUCTION',
    'GAS_RANGE', 'MICROWAVE', 'ELEVATOR', 'CCTV', 'DOOR_SECURITY', 'INTERPHONE', 'INTERNET', 'VERANDA', 'PARKING_LOT']),
  maintenanceIncluded: new Set(['WATER', 'ELECTRICITY', 'GAS', 'INTERNET', 'TV', 'CLEANING', 'HEATING']),
}
const textLimits: Record<string, number> = { description: 2000, address: 200, addressDetail: 100, buildingName: 100, regionName: 100 }
const intRanges: Record<string, [number, number]> = {
  floor: [-10, 200], totalFloors: [1, 200], roomCount: [0, 50], bathroomCount: [0, 50], minContractMonths: [1, 120],
}
const wonFields = new Set(['salePriceWon', 'depositWon', 'monthlyRentWon', 'maintenanceFeeWon'])
const boolFields = new Set(['parkingAvailable', 'petsAllowed', 'moveInRegistration', 'jeonseLoanAvailable'])
const dateFields = new Set(['approvalDate', 'moveInDate'])

/** 새 매물의 상세 항목 기본값. 모두 미확인(null)이고 코드 배열은 비어 있다. */
const emptyDetails = {
  propertyType: null, transactionType: null, roomStructure: null, salePriceWon: null, depositWon: null,
  monthlyRentWon: null, maintenanceFeeWon: null, maintenanceIncluded: [], areaM2: null, supplyAreaM2: null,
  floor: null, totalFloors: null, roomCount: null, bathroomCount: null, direction: null, directionBasis: null,
  approvalDate: null, parkingAvailable: null, heatingType: null, moveInType: null, moveInDate: null,
  minContractMonths: null, petsAllowed: null, moveInRegistration: null, jeonseLoanAvailable: null, options: [],
} satisfies Partial<OwnerListing>

const status = (code: number) => new HttpResponse(null, { status: code })
const json = (body: object) => HttpResponse.json(body, { headers: noStore })
const view = ({ owner: _owner, ...listing }: Stored): OwnerListing => listing as OwnerListing
const now = () => new Date().toISOString()

/** 세션·CSRF·소유권 확인. 통과하면 회원 ID와 (있으면) 매물을 돌려준다. */
function authorize(request: Request, listingId?: string): Response | { owner: string; listing?: Stored } {
  const member = currentMember()
  const changes = request.method !== 'GET'
  if (changes && !hasValidCsrf(request)) return status(403)
  if (!member) return status(changes ? 403 : 401)
  if (listingId === undefined) return { owner: member.id }
  const listing = listings.get(listingId)
  if (!listing || listing.owner !== member.id || listing.status === 'DELETED') return status(404)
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

const editableFields = new Set(['title', 'description', 'address', 'addressDetail', 'buildingName', 'regionName',
  'latitude', 'longitude', 'propertyType', 'transactionType', 'roomStructure', 'salePriceWon', 'depositWon',
  'monthlyRentWon', 'maintenanceFeeWon', 'maintenanceIncluded', 'areaM2', 'supplyAreaM2', 'floor', 'totalFloors',
  'roomCount', 'bathroomCount', 'direction', 'directionBasis', 'approvalDate', 'parkingAvailable', 'heatingType',
  'moveInType', 'moveInDate', 'minContractMonths', 'petsAllowed', 'moveInRegistration', 'jeonseLoanAvailable', 'options'])

/** 백엔드처럼 달력에 있는 1000년 이후 날짜만 받는다(2015-02-30 같은 값은 거부). */
function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d))
  return y >= 1000 && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
}

function validField(field: string, value: unknown): boolean {
  if (!editableFields.has(field)) return false
  if (field in arraySets) {
    if (value === null) return true
    return Array.isArray(value) && new Set(value).size === value.length && value.every(v => arraySets[field].has(v))
  }
  if (value === null) return field !== 'title'
  if (field === 'title') return typeof value === 'string' && value.trim().length >= 1 && value.trim().length <= 100
  if (field in textLimits) return typeof value === 'string' && value.length <= textLimits[field]
  if (field in codeSets) return typeof value === 'string' && codeSets[field].has(value)
  if (field in intRanges) return Number.isInteger(value) && (value as number) >= intRanges[field][0] && (value as number) <= intRanges[field][1]
  if (wonFields.has(field)) return Number.isSafeInteger(value) && (value as number) >= 0
  if (boolFields.has(field)) return typeof value === 'boolean'
  if (dateFields.has(field)) return typeof value === 'string' && validDate(value)
  if (field === 'latitude') return typeof value === 'number' && Math.abs(value) <= 90
  if (field === 'longitude') return typeof value === 'number' && Math.abs(value) <= 180
  if (field === 'areaM2' || field === 'supplyAreaM2') return typeof value === 'number' && value > 0 && value <= 99999.99
  return false
}

/** 백엔드 Listing.hasPublicationFields와 같다. 거래 유형별 가격이 필요하다. */
function hasPublicationFields(l: Stored) {
  const positive = (won: number | null) => won !== null && won > 0
  const price = l.transactionType === 'SALE' ? positive(l.salePriceWon)
    : l.transactionType === 'JEONSE' ? positive(l.depositWon)
    : l.transactionType ? l.depositWon !== null && positive(l.monthlyRentWon) : false
  return Boolean(l.title.trim() && l.address && l.regionName && l.latitude !== null && l.longitude !== null && price)
}

function photosOf(listingId: string): StoredPhoto[] {
  if (!photos.has(listingId)) photos.set(listingId, [])
  return photos.get(listingId)!
}

function photoTransfer(listingId: string, file: string, method: 'GET' | 'PUT', sizeBytes: number) {
  return { url: `${storageOrigin}/photos/${listingId}/${file}`, method, sizeBytes,
    expiresAt: new Date(Date.now() + (method === 'PUT' ? 15 : 5) * 60_000).toISOString() }
}

/** READY를 순서대로, 이어서 UPLOADING을 만든 순서대로 보여 준다. */
function photoView(photo: StoredPhoto): OwnerPhoto {
  const { file, ...rest } = photo
  const listingId = [...photos.entries()].find(([, list]) => list.includes(photo))![0]
  return { ...rest, transfer: photo.status === 'READY' ? photoTransfer(listingId, file, 'GET', photo.sizeBytes) : null }
}

/** 방문자 상세에 붙일 공개 매물의 사진. */
export function publicPhotosOf(listingId: string) {
  return photosOf(listingId).filter(p => p.status === 'READY').sort((a, b) => a.position! - b.position!)
    .map(p => ({ photoId: p.photoId, transfer: photoTransfer(listingId, p.file, 'GET', p.sizeBytes) }))
}

const cell = (value: number) => Math.floor(value / 0.01) * 0.01 + 0.005

/** 방문자 mock(listings.ts)에 더할 공개 매물. 위치는 0.01° 칸 중심의 근사 좌표만 쓴다. */
export function publishedOwnerListings(): PublicListingDetail[] {
  return [...listings.values()].filter(l => l.status === 'PUBLISHED').map(l => ({
    listingId: l.listingId, title: l.title, regionName: l.regionName,
    approxLatitude: cell(l.latitude!), approxLongitude: cell(l.longitude!),
    propertyType: l.propertyType, transactionType: l.transactionType, roomStructure: l.roomStructure,
    roomCount: l.roomCount,
    // 백엔드처럼 거래 유형에 맞는 가격만 방문자에게 보인다.
    salePriceWon: l.transactionType === 'SALE' ? l.salePriceWon : null,
    depositWon: l.transactionType && l.transactionType !== 'SALE' ? l.depositWon : null,
    monthlyRentWon: l.transactionType === 'MONTHLY' || l.transactionType === 'SHORT_TERM' ? l.monthlyRentWon : null,
    areaM2: l.areaM2,
    description: l.description, maintenanceFeeWon: l.maintenanceFeeWon, maintenanceIncluded: l.maintenanceIncluded,
    supplyAreaM2: l.supplyAreaM2, floor: l.floor, totalFloors: l.totalFloors, bathroomCount: l.bathroomCount,
    direction: l.direction, directionBasis: l.directionBasis,
    // 방문자에게는 사용승인 연도만 보인다.
    approvalYear: l.approvalDate ? Number(l.approvalDate.slice(0, 4)) : null,
    parkingAvailable: l.parkingAvailable, heatingType: l.heatingType, moveInType: l.moveInType, moveInDate: l.moveInDate,
    minContractMonths: l.minContractMonths, petsAllowed: l.petsAllowed, moveInRegistration: l.moveInRegistration,
    jeonseLoanAvailable: l.jeonseLoanAvailable, options: l.options, photos: publicPhotosOf(l.listingId),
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
      description: null, address: null, addressDetail: null, buildingName: null, regionName: null, latitude: null,
      longitude: null, ...emptyDetails, publishedTourId: null, createdAt: time, updatedAt: time,
    }
    listings.set(listing.listingId, listing)
    return json(view(listing))
  }),

  http.get('/api/listings/mine', ({ request }) => {
    const auth = authorize(request)
    if (auth instanceof Response) return auth
    return json([...listings.values()].filter(l => l.owner === auth.owner && l.status !== 'DELETED').reverse().map(view))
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
    if (Object.entries(body).some(([field, value]) => !validField(field, value))) return status(400)
    const next: Stored = { ...listing, ...(body as Partial<EditableListing>), updatedAt: now() }
    if (typeof body.title === 'string') next.title = body.title.trim()
    // 백엔드처럼 앞뒤 공백을 지우고, 빈 글자는 미확인(null)으로 저장한다.
    for (const field of Object.keys(textLimits) as (keyof typeof textLimits & keyof Stored)[]) {
      if (typeof body[field] === 'string') (next as Record<string, unknown>)[field] = (body[field] as string).trim() || null
    }
    for (const field of Object.keys(arraySets) as ('options' | 'maintenanceIncluded')[]) {
      if (field in body) next[field] = [...(next[field] ?? [])].sort()
    }
    if ((next.latitude === null) !== (next.longitude === null)) return status(400)
    if (next.moveInType !== 'DATE') next.moveInDate = null
    else if (!next.moveInDate) return status(400)
    if (next.floor !== null && next.totalFloors !== null && next.floor > next.totalFloors) return status(400)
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

  http.delete('/api/listings/:listingId', ({ request, params }) => {
    const auth = authorize(request, String(params.listingId))
    if (auth instanceof Response) return auth
    const listing = auth.listing!
    if (listing.status !== 'DRAFT') return status(409)
    listing.status = 'DELETED'
    for (const photo of photos.get(listing.listingId) ?? []) photoObjects.delete(`${listing.listingId}/${photo.file}`)
    photos.delete(listing.listingId)
    return new HttpResponse(null, { status: 204 })
  }),

  http.get('/api/listings/:listingId/photos', ({ request, params }) => {
    const auth = authorize(request, String(params.listingId))
    if (auth instanceof Response) return auth
    const list = photosOf(auth.listing!.listingId)
    const ordered = [...list.filter(p => p.status === 'READY').sort((a, b) => a.position! - b.position!),
      ...list.filter(p => p.status === 'UPLOADING')]
    return json(ordered.map(photoView))
  }),

  http.post('/api/listings/:listingId/photos', async ({ request, params }) => {
    const auth = authorize(request, String(params.listingId))
    if (auth instanceof Response) return auth
    const listing = auth.listing!
    const { contentType, sizeBytes } = await request.json() as { contentType?: string; sizeBytes?: number }
    if ((contentType !== 'image/jpeg' && contentType !== 'image/webp') || !Number.isSafeInteger(sizeBytes)
      || sizeBytes! <= 0 || sizeBytes! > 5 * 1024 * 1024) return status(400)
    if (listing.status === 'HIDDEN' || photosOf(listing.listingId).length >= MAX_PHOTOS) return status(409)
    const photoId = crypto.randomUUID()
    const file = `${photoId}.${contentType === 'image/webp' ? 'webp' : 'jpg'}`
    photosOf(listing.listingId).push({ photoId, status: 'UPLOADING', contentType, sizeBytes: sizeBytes!, position: null,
      createdAt: now(), file })
    return json({ photoId, transfer: photoTransfer(listing.listingId, file, 'PUT', sizeBytes!) })
  }),

  http.post('/api/listings/:listingId/photos/:photoId/complete', ({ request, params }) => {
    const auth = authorize(request, String(params.listingId))
    if (auth instanceof Response) return auth
    const listingId = auth.listing!.listingId
    const photo = photosOf(listingId).find(p => p.photoId === params.photoId)
    if (!photo) return status(404)
    if (photo.status === 'UPLOADING') {
      if (photoObjects.get(`${listingId}/${photo.file}`)?.bytes.byteLength !== photo.sizeBytes) return status(409)
      photo.position = photosOf(listingId).filter(p => p.status === 'READY').length
      photo.status = 'READY'
    }
    return json(photoView(photo))
  }),

  http.put('/api/listings/:listingId/photos/order', async ({ request, params }) => {
    const auth = authorize(request, String(params.listingId))
    if (auth instanceof Response) return auth
    if (auth.listing!.status === 'HIDDEN') return status(409)
    const { photoIds } = await request.json() as { photoIds?: string[] }
    const ready = photosOf(auth.listing!.listingId).filter(p => p.status === 'READY')
    if (!Array.isArray(photoIds) || photoIds.length !== ready.length || new Set(photoIds).size !== ready.length
      || !ready.every(p => photoIds.includes(p.photoId))) return status(400)
    for (const photo of ready) photo.position = photoIds.indexOf(photo.photoId)
    return new HttpResponse(null, { status: 204 })
  }),

  http.delete('/api/listings/:listingId/photos/:photoId', ({ request, params }) => {
    const auth = authorize(request, String(params.listingId))
    if (auth instanceof Response) return auth
    const listingId = auth.listing!.listingId
    if (auth.listing!.status === 'HIDDEN') return status(409)
    const list = photosOf(listingId)
    const photo = list.find(p => p.photoId === params.photoId)
    if (!photo) return status(404)
    photoObjects.delete(`${listingId}/${photo.file}`)
    list.splice(list.indexOf(photo), 1)
    list.filter(p => p.status === 'READY').sort((a, b) => a.position! - b.position!).forEach((p, i) => { p.position = i })
    return new HttpResponse(null, { status: 204 })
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
