import type { RoomType } from './api'

const roomTypeLabels: Record<RoomType, string> = {
  ONE_ROOM: '원룸', TWO_ROOM: '투룸', OFFICETEL: '오피스텔', OTHER: '기타',
}
const squareMetersPerPyeong = 3.3058

export function roomTypeLabel(type: RoomType | null): string | null {
  return type ? roomTypeLabels[type] : null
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

export function formatPrice(deposit: number | null, rent: number | null): string {
  // 월세가 0이면 전세 매물이다.
  if (rent === 0) return `전세 ${formatWon(deposit)}`
  return `보증금 ${formatWon(deposit)} / 월세 ${formatWon(rent)}`
}

export function formatArea(areaM2: number | null): string | null {
  if (areaM2 === null) return null
  return `${areaM2.toLocaleString('ko-KR')}㎡ (약 ${(areaM2 / squareMetersPerPyeong).toFixed(1)}평)`
}
