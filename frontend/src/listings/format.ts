import type { PriceFields, PropertyType, PublicListingDetail, RoomStructure, TransactionType } from './api'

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

// 상세 항목 코드의 표시 이름. 코드 목록은 계약(결정 0011)과 같다.
export const optionLabels: Record<string, string> = {
  REFRIGERATOR: '냉장고', WASHER: '세탁기', AIR_CONDITIONER: '에어컨', BED: '침대', WARDROBE: '옷장', DESK: '책상',
  TV: 'TV', INDUCTION: '인덕션', GAS_RANGE: '가스레인지', MICROWAVE: '전자레인지', ELEVATOR: '엘리베이터', CCTV: 'CCTV',
  DOOR_SECURITY: '현관 보안', INTERPHONE: '인터폰', INTERNET: '인터넷', VERANDA: '베란다', PARKING_LOT: '주차장',
}
export const feeItemLabels: Record<string, string> = {
  WATER: '수도', ELECTRICITY: '전기', GAS: '가스', INTERNET: '인터넷', TV: 'TV', CLEANING: '청소', HEATING: '난방',
}
export const directionLabels: Record<string, string> = {
  N: '북향', NE: '북동향', E: '동향', SE: '남동향', S: '남향', SW: '남서향', W: '서향', NW: '북서향',
}
export const directionBasisLabels: Record<string, string> = { MAIN_ROOM: '안방', LIVING_ROOM: '거실', ENTRANCE: '현관' }
export const heatingLabels: Record<string, string> = { INDIVIDUAL: '개별난방', CENTRAL: '중앙난방', DISTRICT: '지역난방' }
export const moveInLabels: Record<string, string> = { IMMEDIATE: '즉시 입주', NEGOTIABLE: '협의 가능', DATE: '날짜 지정' }

/** 층 표시. 지하는 B1처럼 쓴다. */
export function formatFloor(floor: number | null, totalFloors: number | null): string | null {
  if (floor === null && totalFloors === null) return null
  const current = floor === null ? '?' : floor < 0 ? `B${-floor}` : `${floor}`
  return totalFloors === null ? `${current}층` : `${current}층 / ${totalFloors}층`
}

/** 관리비 한 줄. 0은 "관리비 없음"이고 미확인이면 표시하지 않는다. */
export function maintenanceText(listing: PublicListingDetail): string | null {
  if (listing.maintenanceFeeWon === null) return null
  if (listing.maintenanceFeeWon === 0) return '관리비 없음'
  const included = listing.maintenanceIncluded.map(code => feeItemLabels[code] ?? code).join('·')
  return `관리비 ${formatWon(listing.maintenanceFeeWon)}${included ? ` (${included} 포함)` : ''}`
}
