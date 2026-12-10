import { apiJson, apiNoContent, type ApiRequest, type ErrorMessages } from '@/lib/api/client'
import type { JobErrorCode, JobStatus, Transfer } from '@/media/api'
import type { PriceFields, PropertyType, RoomStructure } from '../api'

// contracts/README.md의 "매물과 투어 공개" 중 등록자 API를 따른다. 회원 세션과 CSRF를 쓴다.
export type ListingStatus = 'DRAFT' | 'PUBLISHED' | 'HIDDEN'
export type ReviewStatus = 'PENDING' | 'APPROVED' | 'REJECTED'

export type Direction = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW'
export type DirectionBasis = 'MAIN_ROOM' | 'LIVING_ROOM' | 'ENTRANCE'
export type HeatingType = 'INDIVIDUAL' | 'CENTRAL' | 'DISTRICT'
export type MoveInType = 'IMMEDIATE' | 'NEGOTIABLE' | 'DATE'

/**
 * 방문자에게도 보이는 상세 항목(결정 0011). null은 미확인이고 0·false는 실제 값이다.
 * options·maintenanceIncluded는 코드 배열이며 비어 있으면 선택한 항목이 없다는 뜻이다.
 */
export type ListingDetails = PriceFields & {
  propertyType: PropertyType | null
  roomStructure: RoomStructure | null
  maintenanceFeeWon: number | null
  maintenanceIncluded: string[]
  areaM2: number | null
  supplyAreaM2: number | null
  floor: number | null
  totalFloors: number | null
  roomCount: number | null
  bathroomCount: number | null
  direction: Direction | null
  directionBasis: DirectionBasis | null
  approvalDate: string | null
  parkingAvailable: boolean | null
  heatingType: HeatingType | null
  moveInType: MoveInType | null
  moveInDate: string | null
  minContractMonths: number | null
  petsAllowed: boolean | null
  moveInRegistration: boolean | null
  jeonseLoanAvailable: boolean | null
  options: string[]
}

/** 소유자 본인에게만 오는 매물. 상세 주소·건물명·정확한 좌표를 담는다. */
export type OwnerListing = ListingDetails & {
  listingId: string
  status: ListingStatus
  title: string
  description: string | null
  address: string | null
  addressDetail: string | null
  buildingName: string | null
  regionName: string | null
  latitude: number | null
  longitude: number | null
  publishedTourId: string | null
  /** 관리자가 숨긴 이유와 시각. HIDDEN이 아니면 null이고, 예전에 숨긴 매물은 HIDDEN이어도 null일 수 있다. */
  hiddenReason: string | null
  hiddenAt: string | null
  createdAt: string
  updatedAt: string
}

export type EditableListing = ListingDetails & Pick<OwnerListing, 'title' | 'description' | 'address' | 'addressDetail'
  | 'buildingName' | 'regionName' | 'latitude' | 'longitude'>

export type ListingJob = {
  jobId: string
  status: JobStatus
  errorCode: JobErrorCode | null
  attemptCount: number
  createdAt: string
}

export type Tour = {
  tourId: string
  jobId: string
  reviewStatus: ReviewStatus
  createdAt: string
  reviewedAt: string | null
  approvedAt: string | null
  published: boolean
}

const common: Omit<ErrorMessages, 'fallback'> = {
  401: '다시 로그인하세요.',
  403: '요청 권한을 확인하지 못했습니다. 새로고침한 뒤 다시 시도하세요.',
  404: '매물을 찾을 수 없습니다. 삭제됐거나 다른 계정의 매물입니다.',
  502: '스토리지 요청에 실패했습니다. 잠시 후 다시 시도하세요.',
  503: '지금은 파일 처리 기능을 쓸 수 없습니다.',
}

/** 상태를 바꾸는 요청(GET 외)에만 CSRF 헤더를 붙인다. */
const withCsrf = (request: Omit<ApiRequest, 'csrf'>): ApiRequest =>
  ({ ...request, csrf: (request.method ?? 'GET') !== 'GET' })

function listingApi<T>(path: string, request: Omit<ApiRequest, 'csrf'>, messages: ErrorMessages): Promise<T> {
  return apiJson<T>(`/listings${path}`, withCsrf(request), { ...common, ...messages })
}

function listingCommand(path: string, request: Omit<ApiRequest, 'csrf'>, messages: ErrorMessages): Promise<void> {
  return apiNoContent(`/listings${path}`, withCsrf(request), { ...common, ...messages })
}

const id = (value: string) => encodeURIComponent(value)

export function createListing(title: string): Promise<OwnerListing> {
  return listingApi('', { method: 'POST', payload: { title } }, {
    400: '제목은 1~100자로 입력하세요.', fallback: '매물을 만들지 못했습니다.',
  })
}

export function getMyListings(signal?: AbortSignal): Promise<OwnerListing[]> {
  return listingApi('/mine', { signal }, { fallback: '내 매물을 불러오지 못했습니다.' })
}

export function getMyListing(listingId: string, signal?: AbortSignal): Promise<OwnerListing> {
  return listingApi(`/${id(listingId)}`, { signal }, {
    400: '매물 주소가 올바르지 않습니다.', fallback: '매물 정보를 불러오지 못했습니다.',
  })
}

/** 바꾼 필드만 보낸다. null은 값을 지운다. */
export function updateListing(listingId: string, changes: Partial<EditableListing>): Promise<OwnerListing> {
  return listingApi(`/${id(listingId)}`, { method: 'PATCH', payload: changes }, {
    400: '입력값을 확인하세요. 위도와 경도는 함께 입력하고, 입주 날짜를 고르면 날짜도 입력해야 합니다.',
    409: '지금 상태에서는 고칠 수 없습니다. 공개 중인 매물은 거래 유형별 가격 등 필수 정보를 지울 수 없고, 숨겨진 매물은 고칠 수 없습니다.',
    fallback: '매물 정보를 저장하지 못했습니다.',
  })
}

export function getListingJobs(listingId: string, signal?: AbortSignal): Promise<ListingJob[]> {
  return listingApi(`/${id(listingId)}/jobs`, { signal }, { fallback: '영상 처리 목록을 불러오지 못했습니다.' })
}

export function getListingTours(listingId: string, signal?: AbortSignal): Promise<Tour[]> {
  return listingApi(`/${id(listingId)}/tours`, { signal }, { fallback: '3D 결과 목록을 불러오지 못했습니다.' })
}

export function reviewTour(listingId: string, tourId: string, decision: 'approve' | 'reject'): Promise<Tour> {
  return listingApi(`/${id(listingId)}/tours/${id(tourId)}/${decision}`, { method: 'POST' }, {
    404: '3D 결과를 찾을 수 없습니다.',
    409: decision === 'approve'
      ? '반려한 결과는 다시 승인할 수 없거나, 숨겨진 매물입니다.'
      : '공개 중인 결과는 반려할 수 없습니다. 공개를 내리거나 다른 결과를 먼저 공개하세요.',
    fallback: decision === 'approve' ? '승인하지 못했습니다.' : '반려하지 못했습니다.',
  })
}

export function publishListing(listingId: string, tourId: string): Promise<OwnerListing> {
  return listingApi(`/${id(listingId)}/publish`, { method: 'POST', payload: { tourId } }, {
    409: '공개하려면 필수 정보(제목·주소·지역명·위치·거래 유형과 가격)와 승인한 3D 결과가 필요합니다.',
    fallback: '공개하지 못했습니다.',
  })
}

export function unpublishListing(listingId: string): Promise<OwnerListing> {
  return listingApi(`/${id(listingId)}/unpublish`, { method: 'POST' }, {
    409: '숨겨진 매물은 관리자만 되돌릴 수 있습니다.', fallback: '공개를 내리지 못했습니다.',
  })
}

/** 비공개(DRAFT) 매물만 지울 수 있다. 지운 매물은 다시 볼 수 없다. */
export function deleteListing(listingId: string): Promise<void> {
  return listingCommand(`/${id(listingId)}`, { method: 'DELETE' }, {
    409: '공개 중이거나 숨겨진 매물은 지울 수 없습니다. 공개를 먼저 내리세요.',
    fallback: '매물을 지우지 못했습니다.',
  })
}

// 매물 사진(결정 0011). 브라우저가 줄여 다시 인코딩한 JPEG·WebP를 OCI에 직접 올린다.
export const MAX_PHOTOS = 10
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024
export type PhotoStatus = 'UPLOADING' | 'READY'
export type OwnerPhoto = {
  photoId: string
  status: PhotoStatus
  contentType: string
  sizeBytes: number
  /** READY 사진의 순서. 0이 대표 사진이고 UPLOADING이면 null이다. */
  position: number | null
  createdAt: string
  /** READY일 때 5분 읽기 URL. */
  transfer: Transfer | null
}
export type StartedPhoto = { photoId: string; transfer: Transfer }

const photoMessages = {
  409: '사진을 바꿀 수 없습니다. 10장까지 올릴 수 있고, 숨겨진 매물은 사진을 바꿀 수 없습니다.',
}

export function getPhotos(listingId: string, signal?: AbortSignal): Promise<OwnerPhoto[]> {
  return listingApi(`/${id(listingId)}/photos`, { signal }, { fallback: '사진을 불러오지 못했습니다.' })
}

export function startPhoto(listingId: string, contentType: string, sizeBytes: number, signal?: AbortSignal): Promise<StartedPhoto> {
  return listingApi(`/${id(listingId)}/photos`, { method: 'POST', payload: { contentType, sizeBytes }, signal }, {
    ...photoMessages, 400: '사진 형식이나 크기를 확인하세요.', fallback: '사진 올리기를 시작하지 못했습니다.',
  })
}

export function completePhoto(listingId: string, photoId: string, signal?: AbortSignal): Promise<OwnerPhoto> {
  return listingApi(`/${id(listingId)}/photos/${id(photoId)}/complete`, { method: 'POST', signal }, {
    409: '사진 저장을 확인하지 못했습니다. 지우고 다시 올려 주세요.', fallback: '사진 저장을 확인하지 못했습니다.',
  })
}

export function reorderPhotos(listingId: string, photoIds: string[]): Promise<void> {
  return listingCommand(`/${id(listingId)}/photos/order`, { method: 'PUT', payload: { photoIds } }, {
    ...photoMessages, 400: '사진 목록이 바뀌었습니다. 새로고침한 뒤 다시 시도하세요.', fallback: '순서를 바꾸지 못했습니다.',
  })
}

export function deletePhoto(listingId: string, photoId: string): Promise<void> {
  return listingCommand(`/${id(listingId)}/photos/${id(photoId)}`, { method: 'DELETE' }, {
    ...photoMessages, fallback: '사진을 지우지 못했습니다.',
  })
}

/** 공개 조건 중 매물 정보 쪽에서 빠진 항목. 백엔드 Listing.hasPublicationFields와 같은 기준이다. */
export function missingPublicationFields(listing: OwnerListing): string[] {
  const missing: string[] = []
  if (!listing.title.trim()) missing.push('제목')
  if (!listing.address) missing.push('상세 주소')
  if (!listing.regionName) missing.push('지역명')
  if (listing.latitude === null || listing.longitude === null) missing.push('지도 위치')
  switch (listing.transactionType) {
    case null: missing.push('거래 유형'); break
    case 'SALE': if (!listing.salePriceWon) missing.push('매매가(0보다 큼)'); break
    case 'JEONSE': if (!listing.depositWon) missing.push('보증금(0보다 큼)'); break
    default:
      if (listing.depositWon === null) missing.push('보증금')
      if (!listing.monthlyRentWon) missing.push('월세(0보다 큼)')
  }
  return missing
}
