import type { PropertyType, PublicListing, TransactionType } from './api'

/**
 * 방문자 지도 필터. 지도 범위 안 공개 매물(최대 200개)을 브라우저에서 거른다. 서버 API는 바꾸지 않는다.
 * 주소 쿼리에 담아 새로고침·공유해도 유지한다: deal=MONTHLY,JEONSE&type=VILLA&price=100000000&rent=500000
 */
export type MapFilters = {
  /** 비어 있으면 모든 거래 유형. */
  deals: TransactionType[]
  /** 비어 있으면 모든 부동산 유형. */
  types: PropertyType[]
  /** 매매가(매매) 또는 보증금(전세·월세·단기임대)의 상한(원). null이면 제한 없음. */
  maxPriceWon: number | null
  /** 월세(월세·단기임대)의 상한(원). null이면 제한 없음. 매매·전세는 월세가 없어 이 조건과 무관하다. */
  maxRentWon: number | null
}

export const DEALS: TransactionType[] = ['MONTHLY', 'JEONSE', 'SHORT_TERM', 'SALE']
export const TYPES: PropertyType[] = ['APARTMENT', 'VILLA', 'OFFICETEL', 'HOUSE']

/** 보증금·매매가 상한 선택지(원). 전세·매매까지 한 목록으로 고를 수 있게 범위를 넓게 둔다. */
export const PRICE_STEPS = [5_000_000, 10_000_000, 30_000_000, 50_000_000, 100_000_000, 200_000_000, 300_000_000,
  500_000_000, 1_000_000_000]
/** 월세 상한 선택지(원). */
export const RENT_STEPS = [300_000, 500_000, 700_000, 1_000_000, 1_500_000]

export const EMPTY_FILTERS: MapFilters = { deals: [], types: [], maxPriceWon: null, maxRentWon: null }

const PARAMS = { deals: 'deal', types: 'type', price: 'price', rent: 'rent' } as const
const PARAM_NAMES = Object.values(PARAMS)

/**
 * 주소 쿼리 중 필터 값만 남긴 쿼리 문자열. 매물 선택(listing) 등 다른 값이 바뀌어도 같으므로, 이 값으로 메모하면
 * 필터를 다시 만들지 않는다. readFilters(new URLSearchParams(key))로 같은 필터를 읽는다.
 */
export function filterKey(params: URLSearchParams): string {
  const only = new URLSearchParams()
  for (const name of PARAM_NAMES) {
    const value = params.get(name)
    if (value !== null) only.set(name, value)
  }
  return only.toString()
}

const RENT_DEALS: readonly TransactionType[] = ['MONTHLY', 'SHORT_TERM']

/** 고른 거래 유형에 월세가 있는 거래(월세·단기임대)가 있거나, 거래 유형을 고르지 않았으면 월세 상한을 쓸 수 있다. */
export function rentApplies(deals: readonly TransactionType[]): boolean {
  return deals.length === 0 || deals.some(deal => RENT_DEALS.includes(deal))
}

/** 매매·전세만 고르면 월세 상한은 아무것도 거르지 않으므로 지운다. 주소와 배지 수에 남지 않게 한다. */
export function normalizeFilters(filters: MapFilters): MapFilters {
  return rentApplies(filters.deals) ? filters : { ...filters, maxRentWon: null }
}

/** 알려진 코드만 남기고 중복을 없앤다. 잘못된 주소 값은 조건이 없는 것으로 본다. */
function codes<T extends string>(raw: string | null, allowed: readonly T[]): T[] {
  if (!raw) return []
  const picked = new Set(raw.split(','))
  return allowed.filter(code => picked.has(code))
}

/** 선택지에 있는 값만 받는다. 주소를 직접 고친 임의 숫자는 무시한다. */
function step(raw: string | null, steps: readonly number[]): number | null {
  if (raw === null || !/^\d+$/.test(raw)) return null
  const value = Number(raw)
  return steps.includes(value) ? value : null
}

export function readFilters(params: URLSearchParams): MapFilters {
  return normalizeFilters({
    deals: codes(params.get(PARAMS.deals), DEALS),
    types: codes(params.get(PARAMS.types), TYPES),
    maxPriceWon: step(params.get(PARAMS.price), PRICE_STEPS),
    maxRentWon: step(params.get(PARAMS.rent), RENT_STEPS),
  })
}

/** 다른 주소 값(listing 등)은 그대로 두고 필터 값만 바꾼다. 조건이 없으면 주소에서 지운다. */
export function writeFilters(params: URLSearchParams, input: MapFilters): URLSearchParams {
  const filters = normalizeFilters(input)
  const next = new URLSearchParams(params)
  const set = (name: string, value: string | null) => (value ? next.set(name, value) : next.delete(name))
  set(PARAMS.deals, DEALS.filter(code => filters.deals.includes(code)).join(',') || null)
  set(PARAMS.types, TYPES.filter(code => filters.types.includes(code)).join(',') || null)
  set(PARAMS.price, filters.maxPriceWon === null ? null : String(filters.maxPriceWon))
  set(PARAMS.rent, filters.maxRentWon === null ? null : String(filters.maxRentWon))
  return next
}

export function activeFilterCount(filters: MapFilters): number {
  return (filters.deals.length > 0 ? 1 : 0) + (filters.types.length > 0 ? 1 : 0)
    + (filters.maxPriceWon !== null ? 1 : 0) + (filters.maxRentWon !== null ? 1 : 0)
}

/** 거래 유형별로 상한과 비교할 가격. 방문자 응답은 거래 유형에 맞는 가격만 담는다(계약). */
function mainPrice(listing: PublicListing): number | null {
  if (!listing.transactionType) return null
  return listing.transactionType === 'SALE' ? listing.salePriceWon : listing.depositWon
}

/**
 * 조건에 맞는지. 값이 없는(미확인) 항목은 그 조건을 고르면 맞지 않는 것으로 본다. 예를 들어 부동산 유형을
 * 고르면 유형을 입력하지 않은 매물은 빠진다. 월세 상한은 월세가 있는 거래(월세·단기임대)에만 적용하고
 * 매매·전세 매물은 그대로 둔다. 거래 유형이 없는 매물(공개 조건상 생기지 않음)은 가격 조건을 고르면 빠진다.
 */
export function matchesFilters(listing: PublicListing, filters: MapFilters): boolean {
  if (filters.deals.length > 0 && (!listing.transactionType || !filters.deals.includes(listing.transactionType))) {
    return false
  }
  if (filters.types.length > 0 && (!listing.propertyType || !filters.types.includes(listing.propertyType))) {
    return false
  }
  if (filters.maxPriceWon !== null) {
    const price = mainPrice(listing)
    if (price === null || price > filters.maxPriceWon) return false
  }
  if (filters.maxRentWon !== null) {
    if (!listing.transactionType) return false
    if (RENT_DEALS.includes(listing.transactionType)
      && (listing.monthlyRentWon === null || listing.monthlyRentWon > filters.maxRentWon)) return false
  }
  return true
}
