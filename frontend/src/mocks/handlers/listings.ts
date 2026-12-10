import { http, HttpResponse } from 'msw'
import type { PublicListing, PublicListingDetail } from '@/listings/api'
import { createSamplePly } from '../samplePly'
import { sampleCollision } from '../sampleCollision'
import { registerSamplePhoto, type SampleScene } from '../samplePhotos'
import { storageOrigin } from './media'
import { publishedOwnerListings } from './ownerListings'

// contracts/README.md의 "매물과 투어 공개" 중 방문자 API를 따른다.
// 근사 좌표는 0.01° 칸 중심이다. 두 매물은 같은 칸에 있어 지도에서 한 점에 겹친다.
// ID를 고정해 두어 /map?listing=<id> 주소를 새로고침해도 같은 매물이 열린다.
// 화면 확인용으로 모든 입력 항목을 채워 둔다. 값이 비는 경우(미확인)는 등록자 mock에서 새 매물을 만들어 확인한다.
type Base = Omit<PublicListing, 'listingId' | 'approxLatitude' | 'approxLongitude'>
type DetailFields = Omit<PublicListingDetail, keyof PublicListing | 'photos'>
type Sample = { id: string; lat: number; lng: number; base: Base; details: DetailFields; scenes: SampleScene[] }

const samples: Sample[] = [
  {
    id: '3f6c2a10-0001-4c4e-9a11-000000000001', lat: 37.565, lng: 126.975, scenes: ['room', 'kitchen', 'bath', 'view'],
    base: { title: '시청역 도보 5분 원룸', regionName: '서울 중구 태평로1가', propertyType: 'OFFICETEL', roomStructure: 'OPEN_ONE_ROOM',
      roomCount: 1, transactionType: 'MONTHLY', salePriceWon: null, depositWon: 10_000_000, monthlyRentWon: 600_000, areaM2: 23.5 },
    details: { description: '남향이라 낮에 밝습니다. 엘리베이터와 무인 택배함이 있고, 시청역 4번 출구에서 걸어서 5분입니다.\n관리비에 수도·인터넷이 포함됩니다.',
      maintenanceFeeWon: 70_000, maintenanceIncluded: ['WATER', 'INTERNET'], supplyAreaM2: 33.06, floor: 4, totalFloors: 7,
      bathroomCount: 1, direction: 'S', directionBasis: 'MAIN_ROOM', approvalYear: 2015, parkingAvailable: false,
      heatingType: 'INDIVIDUAL', moveInType: 'IMMEDIATE', moveInDate: null, minContractMonths: 12, petsAllowed: false,
      moveInRegistration: true, jeonseLoanAvailable: false,
      options: ['AIR_CONDITIONER', 'BED', 'REFRIGERATOR', 'WASHER', 'MICROWAVE', 'INDUCTION', 'WARDROBE', 'DESK', 'ELEVATOR',
        'CCTV', 'DOOR_SECURITY', 'INTERPHONE', 'INTERNET'] },
  },
  {
    id: '3f6c2a10-0002-4c4e-9a11-000000000002', lat: 37.565, lng: 126.975, scenes: ['room', 'kitchen', 'bath'],
    base: { title: '을지로 복층 원룸', regionName: '서울 중구 을지로2가', propertyType: 'VILLA', roomStructure: 'DUPLEX',
      roomCount: 1, transactionType: 'MONTHLY', salePriceWon: null, depositWon: 5_000_000, monthlyRentWon: 700_000, areaM2: 19.8 },
    details: { description: '위층은 침실, 아래층은 생활 공간으로 나뉜 복층입니다. 천장이 높아 답답하지 않습니다.',
      maintenanceFeeWon: 50_000, maintenanceIncluded: ['WATER', 'CLEANING'], supplyAreaM2: 26.4, floor: 3, totalFloors: 5,
      bathroomCount: 1, direction: 'E', directionBasis: 'LIVING_ROOM', approvalYear: 2018, parkingAvailable: false,
      heatingType: 'INDIVIDUAL', moveInType: 'NEGOTIABLE', moveInDate: null, minContractMonths: 12, petsAllowed: true,
      moveInRegistration: true, jeonseLoanAvailable: false,
      options: ['AIR_CONDITIONER', 'REFRIGERATOR', 'WASHER', 'GAS_RANGE', 'WARDROBE', 'DOOR_SECURITY', 'INTERPHONE'] },
  },
  {
    id: '3f6c2a10-0003-4c4e-9a11-000000000003', lat: 37.575, lng: 126.975, scenes: ['room', 'view', 'kitchen', 'bath'],
    base: { title: '광화문 오피스텔', regionName: '서울 종로구 세종로', propertyType: 'OFFICETEL', roomStructure: 'SEPARATED_ONE_ROOM',
      roomCount: 1, transactionType: 'MONTHLY', salePriceWon: null, depositWon: 30_000_000, monthlyRentWon: 950_000, areaM2: 33.1 },
    details: { description: '주방과 침실이 분리된 오피스텔입니다. 지하 주차장 1대 가능하고, 관리비는 사용량에 따라 조금씩 달라집니다.',
      maintenanceFeeWon: 150_000, maintenanceIncluded: ['WATER', 'HEATING', 'CLEANING', 'INTERNET'], supplyAreaM2: 59.5,
      floor: 12, totalFloors: 18, bathroomCount: 1, direction: 'SW', directionBasis: 'LIVING_ROOM', approvalYear: 2011,
      parkingAvailable: true, heatingType: 'CENTRAL', moveInType: 'DATE', moveInDate: '2027-01-15', minContractMonths: 24,
      petsAllowed: false, moveInRegistration: true, jeonseLoanAvailable: true,
      options: ['AIR_CONDITIONER', 'REFRIGERATOR', 'WASHER', 'INDUCTION', 'MICROWAVE', 'TV', 'WARDROBE', 'ELEVATOR', 'CCTV',
        'DOOR_SECURITY', 'INTERPHONE', 'PARKING_LOT'] },
  },
  {
    id: '3f6c2a10-0004-4c4e-9a11-000000000004', lat: 37.555, lng: 126.935, scenes: ['room', 'room', 'kitchen', 'bath', 'view'],
    base: { title: '신촌 투룸', regionName: '서울 서대문구 창천동', propertyType: 'VILLA', roomStructure: 'TWO_ROOM',
      roomCount: 2, transactionType: 'MONTHLY', salePriceWon: null, depositWon: 20_000_000, monthlyRentWon: 800_000, areaM2: 41.3 },
    details: { description: '방 두 개가 마주 보지 않아 룸메이트와 지내기 좋습니다. 베란다에 세탁기가 있고 신촌역까지 걸어서 8분입니다.',
      maintenanceFeeWon: 30_000, maintenanceIncluded: ['WATER'], supplyAreaM2: 52.9, floor: 2, totalFloors: 4,
      bathroomCount: 1, direction: 'SE', directionBasis: 'LIVING_ROOM', approvalYear: 2004, parkingAvailable: true,
      heatingType: 'INDIVIDUAL', moveInType: 'IMMEDIATE', moveInDate: null, minContractMonths: 12, petsAllowed: true,
      moveInRegistration: true, jeonseLoanAvailable: true,
      options: ['AIR_CONDITIONER', 'REFRIGERATOR', 'WASHER', 'GAS_RANGE', 'VERANDA', 'DOOR_SECURITY', 'INTERPHONE', 'PARKING_LOT'] },
  },
  {
    id: '3f6c2a10-0005-4c4e-9a11-000000000005', lat: 37.545, lng: 127.075, scenes: ['room', 'bath'],
    base: { title: '건대입구 원룸', regionName: '서울 광진구 화양동', propertyType: 'HOUSE', roomStructure: 'OPEN_ONE_ROOM',
      roomCount: 1, transactionType: 'SHORT_TERM', salePriceWon: null, depositWon: 3_000_000, monthlyRentWon: 550_000, areaM2: 18.2 },
    details: { description: '3개월부터 계약할 수 있는 단기 임대입니다. 가구와 가전이 모두 있어 짐만 가져오면 됩니다.',
      maintenanceFeeWon: 0, maintenanceIncluded: [], supplyAreaM2: 21.5, floor: -1, totalFloors: 3, bathroomCount: 1,
      direction: 'N', directionBasis: 'ENTRANCE', approvalYear: 1998, parkingAvailable: false, heatingType: 'INDIVIDUAL',
      moveInType: 'IMMEDIATE', moveInDate: null, minContractMonths: 3, petsAllowed: false, moveInRegistration: false,
      jeonseLoanAvailable: false,
      options: ['AIR_CONDITIONER', 'BED', 'REFRIGERATOR', 'WASHER', 'MICROWAVE', 'GAS_RANGE', 'DESK', 'TV', 'INTERNET'] },
  },
  {
    id: '3f6c2a10-0006-4c4e-9a11-000000000006', lat: 35.155, lng: 129.055, scenes: ['view', 'room', 'kitchen', 'bath'],
    base: { title: '서면 오피스텔', regionName: '부산 부산진구 부전동', propertyType: 'OFFICETEL', roomStructure: 'SEPARATED_ONE_ROOM',
      roomCount: 1, transactionType: 'JEONSE', salePriceWon: null, depositWon: 100_000_000, monthlyRentWon: null, areaM2: 29.7 },
    details: { description: '전세 매물입니다. 서면역 지하상가와 바로 이어지고, 고층이라 전망이 트여 있습니다.',
      maintenanceFeeWon: 120_000, maintenanceIncluded: ['WATER', 'GAS', 'HEATING', 'TV'], supplyAreaM2: 54.2, floor: 21,
      totalFloors: 25, bathroomCount: 1, direction: 'S', directionBasis: 'LIVING_ROOM', approvalYear: 2020,
      parkingAvailable: true, heatingType: 'DISTRICT', moveInType: 'DATE', moveInDate: '2027-02-01', minContractMonths: 24,
      petsAllowed: false, moveInRegistration: true, jeonseLoanAvailable: true,
      options: ['AIR_CONDITIONER', 'REFRIGERATOR', 'WASHER', 'INDUCTION', 'MICROWAVE', 'WARDROBE', 'ELEVATOR', 'CCTV',
        'DOOR_SECURITY', 'INTERPHONE', 'INTERNET', 'PARKING_LOT'] },
  },
  {
    id: '3f6c2a10-0007-4c4e-9a11-000000000007', lat: 37.515, lng: 127.105, scenes: ['view', 'room', 'room', 'kitchen', 'bath'],
    base: { title: '잠실 아파트 매매', regionName: '서울 송파구 잠실동', propertyType: 'APARTMENT', roomStructure: 'THREE_PLUS_ROOM',
      roomCount: 3, transactionType: 'SALE', salePriceWon: 1_250_000_000, depositWon: null, monthlyRentWon: null, areaM2: 84.9 },
    details: { description: '방 세 개, 욕실 두 개인 남향 아파트입니다. 단지 안에 놀이터와 커뮤니티 시설이 있고, 잠실역까지 걸어서 10분입니다.',
      maintenanceFeeWon: 320_000, maintenanceIncluded: ['CLEANING', 'HEATING', 'WATER'], supplyAreaM2: 112.4, floor: 15,
      totalFloors: 28, bathroomCount: 2, direction: 'S', directionBasis: 'LIVING_ROOM', approvalYear: 2008,
      parkingAvailable: true, heatingType: 'DISTRICT', moveInType: 'NEGOTIABLE', moveInDate: null, minContractMonths: null,
      petsAllowed: true, moveInRegistration: true, jeonseLoanAvailable: false,
      options: ['AIR_CONDITIONER', 'ELEVATOR', 'CCTV', 'DOOR_SECURITY', 'INTERPHONE', 'VERANDA', 'PARKING_LOT', 'INDUCTION'] },
  },
]

/** 예시 사진 ID: 매물 ID 끝자리와 순번으로 고정한다. */
const photoIdsOf = new Map(samples.map(s => [s.id, s.scenes.map((scene, i) => {
  const photoId = `5a3e0000-0000-4000-8000-${s.id.slice(-2)}00000000${String(i).padStart(2, '0')}`
  return { photoId, file: registerSamplePhoto(s.id, photoId, scene, i) }
})]))

// 계약처럼 코드 배열은 이름순으로 둔다.
const listings: PublicListingDetail[] = samples.map(({ id, lat, lng, base, details }) => ({
  listingId: id, approxLatitude: lat, approxLongitude: lng, ...base, ...details,
  options: [...details.options].sort(), maintenanceIncluded: [...details.maintenanceIncluded].sort(), photos: [],
}))
let samplePly: Uint8Array | null = null

/** 상세를 줄 때마다 5분짜리 사진 읽기 URL을 새로 만든다. */
function withPhotos(listing: PublicListingDetail): PublicListingDetail {
  const sample = photoIdsOf.get(listing.listingId)
  if (!sample) return listing
  const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString()
  // 크기는 그린 뒤에야 알 수 있어 대략값을 넣는다. 화면은 이 값을 쓰지 않는다.
  return { ...listing, photos: sample.map(({ photoId, file }) => ({
    photoId, transfer: { url: `${storageOrigin}/photos/${listing.listingId}/${file}`, method: 'GET', expiresAt, sizeBytes: 60_000 },
  })) }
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
    return listing instanceof Response ? listing : HttpResponse.json(withPhotos(listing), { headers: noStore })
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
      metadata: null,
    }, { headers: noStore })
  }),
]
