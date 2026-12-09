import type { EditableListing, OwnerListing } from './api'

/**
 * 등록 폼 입력칸의 종류와 변환 규칙. 계약(결정 0011)의 값 규칙을 따르며, 빈 칸은 null(미확인)이다.
 * - won: 만원 단위로 입력받아 원 단위 정수로 저장
 * - bool: '' 미확인 / 'true' / 'false'
 * - codes: 코드 배열(체크박스)
 */
type Kind = 'text' | 'won' | 'decimal' | 'int' | 'code' | 'bool' | 'date' | 'codes'
type Spec = { kind: Kind; label: string; min?: number; max?: number; maxLength?: number; required?: boolean }

export const fieldSpecs = {
  title: { kind: 'text', label: '제목', maxLength: 100, required: true },
  description: { kind: 'text', label: '설명', maxLength: 2000 },
  address: { kind: 'text', label: '상세 주소', maxLength: 200 },
  addressDetail: { kind: 'text', label: '동·호수', maxLength: 100 },
  buildingName: { kind: 'text', label: '건물·단지명', maxLength: 100 },
  regionName: { kind: 'text', label: '지역명', maxLength: 100 },
  latitude: { kind: 'decimal', label: '위도', min: -90, max: 90 },
  longitude: { kind: 'decimal', label: '경도', min: -180, max: 180 },
  propertyType: { kind: 'code', label: '부동산 유형' },
  transactionType: { kind: 'code', label: '거래 유형' },
  roomStructure: { kind: 'code', label: '내부 구조' },
  salePriceWon: { kind: 'won', label: '매매가' },
  depositWon: { kind: 'won', label: '보증금' },
  monthlyRentWon: { kind: 'won', label: '월세' },
  maintenanceFeeWon: { kind: 'won', label: '관리비' },
  maintenanceIncluded: { kind: 'codes', label: '관리비 포함 항목' },
  areaM2: { kind: 'decimal', label: '전용 면적', min: 0.01, max: 99999.99 },
  supplyAreaM2: { kind: 'decimal', label: '공급 면적', min: 0.01, max: 99999.99 },
  floor: { kind: 'int', label: '해당 층', min: -10, max: 200 },
  totalFloors: { kind: 'int', label: '전체 층수', min: 1, max: 200 },
  roomCount: { kind: 'int', label: '방 개수', min: 0, max: 50 },
  bathroomCount: { kind: 'int', label: '욕실 개수', min: 0, max: 50 },
  direction: { kind: 'code', label: '방향' },
  directionBasis: { kind: 'code', label: '방향 기준' },
  approvalDate: { kind: 'date', label: '사용승인일' },
  parkingAvailable: { kind: 'bool', label: '주차' },
  heatingType: { kind: 'code', label: '난방' },
  moveInType: { kind: 'code', label: '입주 시기' },
  moveInDate: { kind: 'date', label: '입주 날짜' },
  minContractMonths: { kind: 'int', label: '최소 계약 기간', min: 1, max: 120 },
  petsAllowed: { kind: 'bool', label: '반려동물' },
  moveInRegistration: { kind: 'bool', label: '전입신고' },
  jeonseLoanAvailable: { kind: 'bool', label: '전세대출' },
  options: { kind: 'codes', label: '옵션' },
} satisfies Record<keyof EditableListing, Spec>

export type FieldKey = keyof typeof fieldSpecs
export type Draft = Record<FieldKey, string | string[]>

const toManwon = (won: number) => String(won / 10_000)

export function draftOf(listing: OwnerListing): Draft {
  const draft = {} as Draft
  for (const key of Object.keys(fieldSpecs) as FieldKey[]) {
    const value = listing[key]
    const { kind } = fieldSpecs[key]
    if (kind === 'codes') draft[key] = [...(value as string[])]
    else if (value === null || value === undefined) draft[key] = ''
    else if (kind === 'won') draft[key] = toManwon(value as number)
    else draft[key] = String(value)
  }
  return draft
}

type Parsed = { changes: Partial<EditableListing>; error: string | null }

/** 입력값을 검사하고 저장된 값과 다른 필드만 모은다. */
export function parseDraft(draft: Draft, listing: OwnerListing): Parsed {
  const next: Record<string, unknown> = {}
  for (const key of Object.keys(fieldSpecs) as FieldKey[]) {
    const spec: Spec = fieldSpecs[key]
    const raw = draft[key]
    if (spec.kind === 'codes') { next[key] = [...(raw as string[])].sort(); continue }
    const text = (raw as string).trim()
    if (text === '') {
      if (spec.required) return { changes: {}, error: `${spec.label}을 입력하세요.` }
      next[key] = null
      continue
    }
    switch (spec.kind) {
      case 'text':
        if (spec.maxLength && text.length > spec.maxLength) return { changes: {}, error: `${spec.label}은 ${spec.maxLength}자까지입니다.` }
        next[key] = text
        break
      case 'code': case 'date':
        next[key] = text
        break
      case 'bool':
        next[key] = text === 'true'
        break
      default: {
        const number = Number(text)
        const value = spec.kind === 'won' ? number * 10_000 : number
        const invalid = !Number.isFinite(number) || (spec.kind === 'int' && !Number.isInteger(number))
          || (spec.kind === 'won' && number < 0)
          || (spec.min !== undefined && number < spec.min) || (spec.max !== undefined && number > spec.max)
        if (invalid) return { changes: {}, error: `${spec.label} 값을 확인하세요.` }
        next[key] = spec.kind === 'won' ? Math.round(value) : number
      }
    }
  }
  if ((next.latitude === null) !== (next.longitude === null)) return { changes: {}, error: '위도와 경도는 함께 입력하세요.' }
  if (next.floor !== null && next.totalFloors !== null && (next.floor as number) > (next.totalFloors as number)) {
    return { changes: {}, error: '해당 층이 전체 층수보다 높습니다.' }
  }
  // 입주 날짜는 '날짜 지정'일 때만 보낸다. 백엔드도 다른 입주 시기에서는 날짜를 지운다.
  if (next.moveInType !== 'DATE') next.moveInDate = null
  else if (next.moveInDate === null) return { changes: {}, error: '입주 날짜를 고르세요.' }

  const changes: Record<string, unknown> = {}
  for (const key of Object.keys(next)) {
    const before = listing[key as FieldKey]
    const same = Array.isArray(next[key])
      ? JSON.stringify(next[key]) === JSON.stringify([...(before as string[])].sort())
      : next[key] === before
    if (!same) changes[key] = next[key]
  }
  // 백엔드는 위도·경도를 함께 바꿔야 받는다.
  if ('latitude' in changes || 'longitude' in changes) Object.assign(changes, { latitude: next.latitude, longitude: next.longitude })
  return { changes: changes as Partial<EditableListing>, error: null }
}
