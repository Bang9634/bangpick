import type { PriceFields, PropertyType, RoomStructure, TransactionType } from './api'

export const propertyTypeLabels: Record<PropertyType, string> = {
  APARTMENT: '아파트', VILLA: '빌라', HOUSE: '단독주택', OFFICETEL: '오피스텔',
}
export const transactionTypeLabels: Record<TransactionType, string> = {
  SALE: '매매', JEONSE: '전세', MONTHLY: '월세', SHORT_TERM: '단기임대',
}
export const roomStructureLabels: Record<RoomStructure, string> = {
  OPEN_ONE_ROOM: '오픈형 원룸', SEPARATED_ONE_ROOM: '분리형 원룸', DUPLEX: '복층', TWO_ROOM: '투룸',
  THREE_PLUS_ROOM: '쓰리룸 이상',
}
const squareMetersPerPyeong = 3.3058

export function label<T extends string>(labels: Record<T, string>, value: T | null): string | null {
  return value ? labels[value] : null
}

/** 원 단위 금액을 "1,000만"·"1억 2,000만"처럼 만원 단위로 읽기 쉽게 바꾼다. */
export function formatWon(won: number | null): string {
  if (won === null) return '-'
  if (won < 10_000) return `${won.toLocaleString('ko-KR')}원`
  const manwon = Math.round(won / 10_000)
  const eok = Math.floor(manwon / 10_000)
  const rest = manwon % 10_000
  if (eok === 0) return `${rest.toLocaleString('ko-KR')}만`
  const eokText = `${eok.toLocaleString('ko-KR')}억`
  return rest === 0 ? eokText : `${eokText} ${rest.toLocaleString('ko-KR')}만`
}

/** 거래 유형에 맞춰 가격을 보여 준다. 거래 유형이 없으면 가격을 입력하지 않은 것으로 본다. */
export function formatPrice({ transactionType, salePriceWon, depositWon, monthlyRentWon }: PriceFields): string {
  switch (transactionType) {
    case 'SALE': return `매매 ${formatWon(salePriceWon)}`
    case 'JEONSE': return `전세 ${formatWon(depositWon)}`
    case 'MONTHLY': return `월세 ${formatWon(depositWon)} / ${formatWon(monthlyRentWon)}`
    case 'SHORT_TERM': return `단기 ${formatWon(depositWon)} / ${formatWon(monthlyRentWon)}`
    default: return '가격 미입력'
  }
}

export function formatArea(areaM2: number | null): string | null {
  if (areaM2 === null) return null
  return `${areaM2.toLocaleString('ko-KR')}㎡ (약 ${(areaM2 / squareMetersPerPyeong).toFixed(1)}평)`
}
