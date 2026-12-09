import { http, HttpResponse } from 'msw'
import type { PublicListing, PublicListingDetail } from '@/listings/api'
import { createSamplePly } from '../samplePly'
import { sampleCollision } from '../sampleCollision'
import { storageOrigin } from './media'
import { publishedOwnerListings } from './ownerListings'

// contracts/README.md의 "매물과 투어 공개" 중 방문자 API를 따른다.
// 근사 좌표는 0.01° 칸 중심이다. 두 매물은 같은 칸에 있어 지도에서 한 점에 겹친다.
// ID를 고정해 두어 /map?listing=<id> 주소를 새로고침해도 같은 매물이 열린다.
type DetailFields = Omit<PublicListingDetail, keyof PublicListing | 'description'>
const emptyDetails: DetailFields = {
  maintenanceFeeWon: null, maintenanceIncluded: [], supplyAreaM2: null, floor: null, totalFloors: null,
  bathroomCount: null, direction: null, directionBasis: null, approvalYear: null, parkingAvailable: null,
  heatingType: null, moveInType: null, moveInDate: null, minContractMonths: null, petsAllowed: null,
  moveInRegistration: null, jeonseLoanAvailable: null, options: [], photos: [],
}
const richDetails: DetailFields = {
  ...emptyDetails, maintenanceFeeWon: 70_000, maintenanceIncluded: ['WATER', 'INTERNET'], supplyAreaM2: 33.06,
  floor: 4, totalFloors: 7, bathroomCount: 1, direction: 'S', directionBasis: 'MAIN_ROOM', approvalYear: 2015,
  parkingAvailable: false, heatingType: 'INDIVIDUAL', moveInType: 'IMMEDIATE', minContractMonths: 12, petsAllowed: false,
  options: ['AIR_CONDITIONER', 'BED', 'REFRIGERATOR', 'WASHER'],
}

const listings: PublicListingDetail[] = [
  sample('3f6c2a10-0001-4c4e-9a11-000000000001', '시청역 도보 5분 원룸', '서울 중구 태평로1가', 37.565, 126.975, 10_000_000, 600_000, 23.5, null, 'OPEN_ONE_ROOM',
    '남향이라 낮에 밝습니다. 엘리베이터 있음.'),
  sample('3f6c2a10-0002-4c4e-9a11-000000000002', '을지로 복층 원룸', '서울 중구 을지로2가', 37.565, 126.975, 5_000_000, 700_000, 19.8, null, 'OPEN_ONE_ROOM', null),
  sample('3f6c2a10-0003-4c4e-9a11-000000000003', '광화문 오피스텔', '서울 종로구 세종로', 37.575, 126.975, 30_000_000, 950_000, 33.1, 'OFFICETEL', 'SEPARATED_ONE_ROOM',
    '관리비 별도. 주차 1대 가능.'),
  sample('3f6c2a10-0004-4c4e-9a11-000000000004', '신촌 투룸', '서울 서대문구 창천동', 37.555, 126.935, 20_000_000, 800_000, 41.3, 'VILLA', 'TWO_ROOM', null),
  sample('3f6c2a10-0005-4c4e-9a11-000000000005', '건대입구 원룸', '서울 광진구 화양동', 37.545, 127.075, 3_000_000, 550_000, 18.2, null, 'OPEN_ONE_ROOM', null),
  sample('3f6c2a10-0006-4c4e-9a11-000000000006', '서면 오피스텔', '부산 부산진구 부전동', 35.155, 129.055, 100_000_000, 0, 29.7, 'OFFICETEL', 'SEPARATED_ONE_ROOM',
    '전세 매물입니다.'),
]
let samplePly: Uint8Array | null = null


function sample(listingId: string, title: string, regionName: string, lat: number, lng: number, deposit: number, rent: number,
  area: number, propertyType: PublicListing['propertyType'], roomStructure: PublicListing['roomStructure'],
  description: string | null): PublicListingDetail {
  return {
    listingId, title, regionName, approxLatitude: lat, approxLongitude: lng, propertyType, roomStructure,
    roomCount: roomStructure === 'TWO_ROOM' ? 2 : 1,
    // 예시 매물은 월세가 0이면 전세로 둔다.
    transactionType: rent === 0 ? 'JEONSE' : 'MONTHLY', salePriceWon: null,
    depositWon: deposit, monthlyRentWon: rent === 0 ? null : rent, areaM2: area, description,
    // 첫 매물만 상세 항목을 채워 두고 나머지는 미확인으로 둔다.
    ...(listingId.endsWith('1') ? richDetails : emptyDetails),
  }
}

const plainNumber = /^\s*[+-]?\d{1,3}(\.\d{1,12})?\s*$/
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const noStore = { 'Cache-Control': 'no-store' }

/** 고정 예시 매물에 등록자 mock에서 공개한 매물을 더한다. */
const allListings = () => [...listings, ...publishedOwnerListings()]

function findListing(id: unknown): PublicListingDetail | Response {
  if (typeof id !== 'string' || !uuid.test(id)) return new HttpResponse(null, { status: 400 })
  return allListings().find(l => l.listingId === id) ?? new HttpResponse(null, { status: 404 })
}

/** 지도 목록에는 계약의 publicListing 필드만 담는다. */
function summary(l: PublicListingDetail): PublicListing {
  return {
    listingId: l.listingId, title: l.title, regionName: l.regionName, approxLatitude: l.approxLatitude,
    approxLongitude: l.approxLongitude, propertyType: l.propertyType, transactionType: l.transactionType,
    roomStructure: l.roomStructure, roomCount: l.roomCount, salePriceWon: l.salePriceWon, depositWon: l.depositWon,
    monthlyRentWon: l.monthlyRentWon, areaM2: l.areaM2,
  }
}

export const listingHandlers = [
  http.get('/api/public/listings', ({ request }) => {
    const parts = new URL(request.url).searchParams.get('bbox')?.split(',') ?? []
    if (parts.length !== 4 || !parts.every(part => plainNumber.test(part))) {
      return new HttpResponse(null, { status: 400 })
    }
    const [minLng, minLat, maxLng, maxLat] = parts.map(Number)
    if (minLng > maxLng || minLat > maxLat || [minLng, maxLng].some(v => Math.abs(v) > 180)
      || [minLat, maxLat].some(v => Math.abs(v) > 90)) {
      return new HttpResponse(null, { status: 400 })
    }
    const found = allListings().filter(l => l.approxLatitude >= minLat && l.approxLatitude <= maxLat
      && l.approxLongitude >= minLng && l.approxLongitude <= maxLng)
    const sorted = [...found].sort((a, b) => a.listingId.localeCompare(b.listingId))
    return HttpResponse.json(sorted.slice(0, 200).map(summary), { headers: noStore })
  }),

  http.get('/api/public/listings/:listingId', ({ params }) => {
    const listing = findListing(params.listingId)
    return listing instanceof Response ? listing : HttpResponse.json(listing, { headers: noStore })
  }),

  // 방문자 투어는 세션·CSRF 없이 5분짜리 읽기 URL을 받는다. PLY는 코드에서 만든 정육면체이며,
  // 파일 응답은 media.ts의 스토리지 handler(outputs/:jobId/mock/room.ply)가 맡는다.
  http.post('/api/public/listings/:listingId/tour', async ({ params }) => {
    const listing = findListing(params.listingId)
    if (listing instanceof Response) return listing
    samplePly ??= createSamplePly()
    const glb = await sampleCollision()
    const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString()
    return HttpResponse.json({
      tourId: `tour-${listing.listingId}`,
      transfer: { url: `${storageOrigin}/outputs/${listing.listingId}/mock/room.ply`, method: 'GET', expiresAt,
        sizeBytes: samplePly.byteLength },
      collision: { url: `${storageOrigin}/outputs/${listing.listingId}/mock/room.collision.glb`, method: 'GET',
        expiresAt, sizeBytes: glb.byteLength },
    }, { headers: noStore })
  }),
]
