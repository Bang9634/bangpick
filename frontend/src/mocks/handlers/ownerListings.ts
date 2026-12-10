import { http, HttpResponse } from 'msw'
import type { PublicListingDetail } from '@/listings/api'
import type { AdminListing } from '@/listings/admin/api'
import type { EditableListing, ListingJob, OwnerListing, OwnerPhoto, Tour } from '@/listings/owner/api'
import { currentMember } from '../session'
import { registerSamplePhoto, unregisterSamplePhoto, type SampleScene } from '../samplePhotos'
import { hasValidCsrf } from './auth'
import { jobsOfListing, photoObjects, setUploadCheck, statusOf, storageOrigin } from './media'

// contracts/README.md의 "매물과 투어 공개" 중 등록자 API를 흉내 낸다. 새로고침하면 초기화된다.
// 투어 버전은 매물에 연결된 작업이 RESULT_READY가 되면 처음 조회할 때 PENDING으로 만든다.
// 지운 매물은 DELETED로 남겨 두고 모든 응답에서 404로 다룬다(계약의 "매물 삭제").
type Stored = Omit<OwnerListing, 'status'> & { status: OwnerListing['status'] | 'DELETED'; owner: string; hiddenBy: string | null }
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
const view = ({ owner: _owner, hiddenBy: _hiddenBy, ...listing }: Stored): OwnerListing => listing as OwnerListing
const now = () => new Date().toISOString()

/**
 * 관리자 화면 확인용으로 다른 회원의 매물을 미리 넣는다. 공개 매물은 방문자 지도에도 보이고,
 * 관리자가 숨기면 지도에서 빠진다. 숨긴 매물 하나는 V11 이전처럼 사유 기록이 없다.
 * 화면 확인용으로 입력 항목을 모두 채우고 예시 사진을 붙인다.
 */
function seedOtherMembersListings() {
  const base = {
    owner: 'mock-other-member', hiddenBy: null, hiddenReason: null, hiddenAt: null,
    createdAt: '2026-12-01T09:00:00Z', updatedAt: '2026-12-08T09:00:00Z',
  }
  const seeds: (Stored & { scenes: SampleScene[] })[] = [
    // 테스트 관리자 본인의 숨긴 매물. 등록자 화면(/my/listings)에서 숨김 사유 표시를 확인할 수 있다.
    { ...base, owner: 'mock-admin', listingId: '7b1e0000-0000-4000-8000-000000000003', status: 'HIDDEN',
      title: '관리자 본인의 숨긴 매물', description: '서교동 골목 안쪽이라 조용합니다. 홍대입구역까지 걸어서 10분입니다.',
      address: '서울특별시 마포구 예시로 3', addressDetail: '201호', buildingName: '예시하우스',
      regionName: '서울 마포구 서교동', latitude: 37.5535, longitude: 126.9195,
      propertyType: 'VILLA', transactionType: 'MONTHLY', roomStructure: 'SEPARATED_ONE_ROOM',
      salePriceWon: null, depositWon: 10_000_000, monthlyRentWon: 650_000, maintenanceFeeWon: 60_000,
      maintenanceIncluded: ['WATER', 'INTERNET'], areaM2: 24.8, supplyAreaM2: 31.2, floor: 2, totalFloors: 4,
      roomCount: 1, bathroomCount: 1, direction: 'SE', directionBasis: 'MAIN_ROOM', approvalDate: '2016-05-20',
      parkingAvailable: false, heatingType: 'INDIVIDUAL', moveInType: 'NEGOTIABLE', moveInDate: null,
      minContractMonths: 12, petsAllowed: false, moveInRegistration: true, jeonseLoanAvailable: false,
      options: ['AIR_CONDITIONER', 'REFRIGERATOR', 'WASHER', 'GAS_RANGE', 'WARDROBE', 'DOOR_SECURITY', 'INTERNET'],
      publishedTourId: null, hiddenReason: '사진과 3D 투어가 서로 다른 집입니다.\n같은 집의 사진으로 바꿔 주세요.',
      hiddenBy: 'mock-admin', hiddenAt: '2026-12-09T09:00:00Z', updatedAt: '2026-12-09T09:00:00Z',
      scenes: ['room', 'bath'] },
    { ...base, listingId: '7b1e0000-0000-4000-8000-000000000001', status: 'PUBLISHED', title: '합정역 신축 원룸',
      description: '2024년 준공 신축입니다. 합정역 7번 출구에서 걸어서 3분이고, 붙박이 가전이 모두 새 제품입니다.',
      address: '서울특별시 마포구 예시로 1', addressDetail: '502호', buildingName: '합정 예시빌',
      regionName: '서울 마포구 합정동', latitude: 37.5495, longitude: 126.9135,
      propertyType: 'VILLA', transactionType: 'MONTHLY', roomStructure: 'OPEN_ONE_ROOM',
      salePriceWon: null, depositWon: 5_000_000, monthlyRentWon: 500_000, maintenanceFeeWon: 80_000,
      maintenanceIncluded: ['WATER', 'INTERNET', 'TV'], areaM2: 20.5, supplyAreaM2: 27.3, floor: 5, totalFloors: 6,
      roomCount: 1, bathroomCount: 1, direction: 'S', directionBasis: 'MAIN_ROOM', approvalDate: '2024-03-15',
      parkingAvailable: true, heatingType: 'INDIVIDUAL', moveInType: 'DATE', moveInDate: '2027-01-02',
      minContractMonths: 12, petsAllowed: true, moveInRegistration: true, jeonseLoanAvailable: false,
      options: ['AIR_CONDITIONER', 'BED', 'REFRIGERATOR', 'WASHER', 'INDUCTION', 'MICROWAVE', 'WARDROBE', 'DESK',
        'ELEVATOR', 'CCTV', 'DOOR_SECURITY', 'INTERPHONE', 'PARKING_LOT'],
      publishedTourId: 'mock-seed-tour', scenes: ['room', 'kitchen', 'bath', 'view'] },
    { ...base, listingId: '7b1e0000-0000-4000-8000-000000000002', status: 'HIDDEN', title: '망원동 투룸',
      description: '망원시장 근처 투룸입니다. 거실 겸 주방이 넓고 베란다가 있습니다.',
      address: '서울특별시 마포구 예시로 2', addressDetail: '302호', buildingName: '망원 예시맨션',
      regionName: '서울 마포구 망원동', latitude: 37.5565, longitude: 126.9045,
      propertyType: 'APARTMENT', transactionType: 'JEONSE', roomStructure: 'TWO_ROOM',
      salePriceWon: null, depositWon: 180_000_000, monthlyRentWon: null, maintenanceFeeWon: 110_000,
      maintenanceIncluded: ['WATER', 'HEATING', 'CLEANING'], areaM2: 44.6, supplyAreaM2: 59.9, floor: 3, totalFloors: 5,
      roomCount: 2, bathroomCount: 1, direction: 'SW', directionBasis: 'LIVING_ROOM', approvalDate: '2002-11-08',
      parkingAvailable: true, heatingType: 'CENTRAL', moveInType: 'IMMEDIATE', moveInDate: null,
      minContractMonths: 24, petsAllowed: false, moveInRegistration: true, jeonseLoanAvailable: true,
      options: ['AIR_CONDITIONER', 'REFRIGERATOR', 'GAS_RANGE', 'VERANDA', 'INTERPHONE', 'PARKING_LOT'],
      publishedTourId: null, scenes: ['room', 'kitchen', 'view'] },
  ]
  for (const { scenes, ...listing } of seeds) {
    // 계약처럼 코드 배열은 이름순으로 둔다.
    listing.options.sort()
    listing.maintenanceIncluded.sort()
    listings.set(listing.listingId, listing)
    photos.set(listing.listingId, scenes.map((scene, position) => {
      const photoId = `5a3e0000-0000-4000-8000-1${listing.listingId.slice(-1)}00000000${String(position).padStart(2, '0')}`
      // 크기는 그린 뒤에야 알 수 있어 대략값을 넣는다.
      return { photoId, status: 'READY' as const, contentType: 'image/jpeg', sizeBytes: 60_000, position,
        createdAt: listing.createdAt, file: registerSamplePhoto(listing.listingId, photoId, scene, position) }
    }))
  }
}
seedOtherMembersListings()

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
      owner: auth.owner, hiddenBy: null, listingId: crypto.randomUUID(), status: 'DRAFT', title: (title as string).trim(),
      description: null, address: null, addressDetail: null, buildingName: null, regionName: null, latitude: null,
      longitude: null, ...emptyDetails, publishedTourId: null, hiddenReason: null, hiddenAt: null,
      createdAt: time, updatedAt: time,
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
    for (const photo of photos.get(listing.listingId) ?? []) {
      photoObjects.delete(`${listing.listingId}/${photo.file}`)
      unregisterSamplePhoto(listing.listingId, photo.file)
    }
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
    unregisterSamplePhoto(listingId, photo.file)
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

// 관리자 API(계약의 "매물과 투어 공개" 중 관리자 경로). 백엔드처럼 위치 정보를 빼고 거래 유형에 맞는 가격만 담는다.
function adminView(l: Stored): AdminListing {
  return {
    listingId: l.listingId, status: l.status as AdminListing['status'], ownerId: l.owner, title: l.title,
    regionName: l.regionName, propertyType: l.propertyType, transactionType: l.transactionType,
    salePriceWon: l.transactionType === 'SALE' ? l.salePriceWon : null,
    depositWon: l.transactionType && l.transactionType !== 'SALE' ? l.depositWon : null,
    monthlyRentWon: l.transactionType === 'MONTHLY' || l.transactionType === 'SHORT_TERM' ? l.monthlyRentWon : null,
    areaM2: l.areaM2, hiddenReason: l.hiddenReason, hiddenBy: l.hiddenBy,
    hiddenAt: l.hiddenAt, createdAt: l.createdAt, updatedAt: l.updatedAt,
  }
}

function authorizeAdmin(request: Request): Response | { admin: string } {
  const member = currentMember()
  const changes = request.method !== 'GET'
  if (changes && !hasValidCsrf(request)) return status(403)
  if (!member) return status(changes ? 403 : 401)
  return member.role === 'ADMIN' ? { admin: member.id } : status(403)
}

export const adminListingHandlers = [
  http.get('/api/admin/listings', ({ request }) => {
    const auth = authorizeAdmin(request)
    if (auth instanceof Response) return auth
    const filter = new URL(request.url).searchParams.get('status')
    if (filter !== null && filter !== 'PUBLISHED' && filter !== 'HIDDEN') return status(400)
    const wanted = filter ? [filter] : ['PUBLISHED', 'HIDDEN']
    const found = [...listings.values()].filter(l => wanted.includes(l.status))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.listingId.localeCompare(a.listingId))
    return json({ items: found.slice(0, 200).map(adminView), hasMore: found.length > 200 })
  }),

  http.post('/api/admin/listings/:listingId/hide', async ({ request, params }) => {
    const auth = authorizeAdmin(request)
    if (auth instanceof Response) return auth
    const body = await request.json().catch(() => null) as { reason?: unknown } | null
    const reason = typeof body?.reason === 'string' ? body.reason.replaceAll('\r\n', '\n').trim() : ''
    // 백엔드처럼 줄바꿈 외의 제어 문자와 서식 문자(BiDi 등)는 받지 않는다.
    if (!reason || reason.length > 500 || /[^\P{Cc}\n\t]|\p{Cf}/u.test(reason)) return status(400)
    const listing = listings.get(String(params.listingId))
    if (!listing || listing.status === 'DELETED') return status(404)
    if (listing.status === 'HIDDEN' && listing.hiddenReason !== null && listing.hiddenReason !== reason) return status(409)
    if (listing.status !== 'HIDDEN' || listing.hiddenReason === null) {
      const time = now()
      Object.assign(listing, {
        status: 'HIDDEN', publishedTourId: null, hiddenReason: reason, hiddenBy: auth.admin, hiddenAt: time,
        updatedAt: time,
      })
    }
    return json(adminView(listing))
  }),

  http.post('/api/admin/listings/:listingId/unhide', ({ request, params }) => {
    const auth = authorizeAdmin(request)
    if (auth instanceof Response) return auth
    const listing = listings.get(String(params.listingId))
    if (!listing || listing.status === 'DELETED') return status(404)
    if (listing.status !== 'HIDDEN') return status(409)
    Object.assign(listing, { status: 'DRAFT', hiddenReason: null, hiddenBy: null, hiddenAt: null, updatedAt: now() })
    return json(adminView(listing))
  }),
]
