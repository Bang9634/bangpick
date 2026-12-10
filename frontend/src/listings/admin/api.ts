import { apiJson, type ApiRequest, type ErrorMessages } from '@/lib/api/client'
import type { PriceFields, PropertyType } from '../api'

// contracts/README.md의 "매물과 투어 공개" 중 관리자 API를 따른다. 백엔드가 요청마다 DB 역할을 확인한다.
// 관리자 응답에도 상세 주소·건물명·정확한 좌표는 없다.
export type AdminListingStatus = 'PUBLISHED' | 'HIDDEN'

export type AdminListing = PriceFields & {
  listingId: string
  status: AdminListingStatus | 'DRAFT'
  /** 내부 회원 ID. 회원 이름·이메일은 저장하지 않는다. */
  ownerId: string
  title: string
  regionName: string | null
  propertyType: PropertyType | null
  areaM2: number | null
  /** 숨긴 동안만 있다. 예전에 숨긴 매물은 HIDDEN이어도 null일 수 있다. */
  hiddenReason: string | null
  hiddenBy: string | null
  hiddenAt: string | null
  createdAt: string
  updatedAt: string
}

/** 최근 수정 순 최대 200개. hasMore이면 더 오래된 매물이 남아 있다. */
export type AdminListingPage = { items: AdminListing[]; hasMore: boolean }

export const MAX_ADMIN_LISTINGS = 200
export const MAX_HIDE_REASON = 500

const common: Omit<ErrorMessages, 'fallback'> = {
  401: '다시 로그인하세요.',
  403: '관리자 권한이 없거나 요청을 확인하지 못했습니다. 새로고침한 뒤 다시 시도하세요.',
  404: '매물을 찾을 수 없습니다. 등록자가 지웠을 수 있습니다.',
}

function adminApi<T>(path: string, request: Omit<ApiRequest, 'csrf'>, messages: ErrorMessages): Promise<T> {
  const csrf = (request.method ?? 'GET') !== 'GET'
  return apiJson<T>(`/admin/listings${path}`, { ...request, csrf }, { ...common, ...messages })
}

const id = (value: string) => encodeURIComponent(value)

/** status를 생략하면 공개·숨김 매물을 모두 받는다. 최근 수정 순으로 최대 200개다. */
export function getAdminListings(status: AdminListingStatus | undefined, signal?: AbortSignal): Promise<AdminListingPage> {
  const query = status ? `?status=${status}` : ''
  return adminApi(query, { signal }, { fallback: '매물 목록을 불러오지 못했습니다.' })
}

export function hideListing(listingId: string, reason: string): Promise<AdminListing> {
  return adminApi(`/${id(listingId)}/hide`, { method: 'POST', payload: { reason } }, {
    400: '숨기는 이유를 1~500자로 입력하세요. 줄바꿈·탭 외의 특수 제어 문자는 쓸 수 없습니다.',
    409: '다른 관리자가 이미 다른 이유로 숨긴 매물입니다.',
    fallback: '매물을 숨기지 못했습니다.',
  })
}

export function unhideListing(listingId: string): Promise<AdminListing> {
  return adminApi(`/${id(listingId)}/unhide`, { method: 'POST' }, {
    409: '이미 숨김이 풀린 매물입니다.', fallback: '숨김을 풀지 못했습니다.',
  })
}
