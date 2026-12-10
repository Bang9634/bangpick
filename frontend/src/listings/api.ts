import { apiJson } from '@/lib/api/client'
import type { Transfer } from '@/media/api'

// contracts/README.md의 "매물과 투어 공개" 중 방문자 API를 따른다. 로그인 없이 호출한다.
// 코드 값은 결정 0011과 계약의 "매물과 투어 공개"를 따른다.
export type PropertyType = 'APARTMENT' | 'VILLA' | 'HOUSE' | 'OFFICETEL'
export type TransactionType = 'SALE' | 'JEONSE' | 'MONTHLY' | 'SHORT_TERM'
export type RoomStructure = 'OPEN_ONE_ROOM' | 'SEPARATED_ONE_ROOM' | 'DUPLEX' | 'TWO_ROOM' | 'THREE_PLUS_ROOM'

/** 가격 표시에 쓰는 필드. 지도 목록·상세·등록자 매물이 모두 가진다. */
export type PriceFields = {
  transactionType: TransactionType | null
  salePriceWon: number | null
  depositWon: number | null
  monthlyRentWon: number | null
}

/** 방문자에게 보이는 매물. 위치는 0.01° 칸 중심의 근사 좌표다. */
export type PublicListing = {
  listingId: string
  title: string
  regionName: string | null
  approxLatitude: number
  approxLongitude: number
  propertyType: PropertyType | null
  roomStructure: RoomStructure | null
  roomCount: number | null
  areaM2: number | null
} & PriceFields
export type PublicPhoto = { photoId: string; transfer: Transfer }

/**
 * 방문자 상세. 상세 주소·건물명·정확한 좌표는 없고, 사용승인일은 연도만 온다.
 * 값이 null이면 등록자가 입력하지 않은 것(미확인)이다.
 */
export type PublicListingDetail = PublicListing & {
  description: string | null
  maintenanceFeeWon: number | null
  maintenanceIncluded: string[]
  supplyAreaM2: number | null
  floor: number | null
  totalFloors: number | null
  bathroomCount: number | null
  direction: string | null
  directionBasis: string | null
  approvalYear: number | null
  parkingAvailable: boolean | null
  heatingType: string | null
  moveInType: string | null
  moveInDate: string | null
  minContractMonths: number | null
  petsAllowed: boolean | null
  moveInRegistration: boolean | null
  jeonseLoanAvailable: boolean | null
  options: string[]
  /** 대표 사진부터 순서대로. 5분 읽기 URL이다. */
  photos: PublicPhoto[]
}
export type PublicTour = { tourId: string; transfer: Transfer; collision: Transfer | null; metadata?: Transfer | null }

/** 지도 범위. 백엔드는 지수 표기와 소수 12자리 초과를 거부하므로 고정 소수로 보낸다. */
export type Bounds = { minLng: number; minLat: number; maxLng: number; maxLat: number }

/** 방문자 목록 한 번에 받는 최대 개수(계약). 이만큼 오면 일부가 잘렸을 수 있다. */
export const MAX_PUBLIC_LISTINGS = 200

export function boundsParam({ minLng, minLat, maxLng, maxLat }: Bounds): string {
  const clamp = (value: number, limit: number, fallback: number) =>
    (Number.isFinite(value) ? Math.min(limit, Math.max(-limit, value)) : fallback).toFixed(6)
  // 날짜 변경선을 넘어 경도가 뒤집히면 백엔드가 거부하므로 경도 전체 범위로 넓힌다.
  const wraps = !(minLng <= maxLng)
  return [
    clamp(wraps ? -180 : minLng, 180, -180), clamp(minLat, 90, -90),
    clamp(wraps ? 180 : maxLng, 180, 180), clamp(maxLat, 90, 90),
  ].join(',')
}

export function getPublicListings(bbox: string, signal?: AbortSignal): Promise<PublicListing[]> {
  return apiJson(`/public/listings?bbox=${encodeURIComponent(bbox)}`, { signal }, {
    400: '지도 범위를 확인하세요.',
    fallback: '매물 목록을 불러오지 못했습니다.',
  })
}

export function getPublicListing(listingId: string, signal?: AbortSignal): Promise<PublicListingDetail> {
  return apiJson(`/public/listings/${encodeURIComponent(listingId)}`, { signal }, {
    400: '매물 주소가 올바르지 않습니다.',
    404: '공개가 끝났거나 없는 매물입니다.',
    fallback: '매물 정보를 불러오지 못했습니다.',
  })
}

/** 둘러보기를 누를 때마다 5분짜리 읽기 URL을 새로 받는다. 받은 즉시 뷰어에 넘긴다. */
export function openPublicTour(listingId: string, signal?: AbortSignal): Promise<PublicTour> {
  return apiJson(`/public/listings/${encodeURIComponent(listingId)}/tour`, { method: 'POST', signal }, {
    404: '이 매물의 3D 투어를 더 이상 볼 수 없습니다.',
    502: '3D 파일을 준비하지 못했습니다. 잠시 후 다시 시도하세요.',
    503: '지금은 3D 투어를 열 수 없습니다. 잠시 후 다시 시도하세요.',
    fallback: '3D 투어를 열지 못했습니다.',
  })
}
