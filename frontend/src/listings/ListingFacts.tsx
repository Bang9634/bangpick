import type { PublicListingDetail } from './api'
import {
  directionBasisLabels, directionLabels, formatArea, formatFloor, heatingLabels, label,
  moveInLabels, optionLabels, propertyTypeLabels, roomStructureLabels,
} from './format'

const yesNo = (value: boolean | null, yes: string, no: string) => (value === null ? null : value ? yes : no)

/**
 * 방문자에게 보이는 상세 항목. 등록자가 입력하지 않은 항목(미확인)은 줄을 만들지 않는다.
 * 0과 '불가'는 실제 값이라 그대로 보여 준다.
 */
export function ListingFacts({ listing }: { listing: PublicListingDetail }) {
  const l = listing
  const supply = l.supplyAreaM2 === null ? null : `공급 ${l.supplyAreaM2.toLocaleString('ko-KR')}㎡`
  const rooms = [l.roomCount === null ? null : `방 ${l.roomCount}`, l.bathroomCount === null ? null : `욕실 ${l.bathroomCount}`]
    .filter(Boolean).join(' · ')
  const direction = l.direction
    ? `${directionLabels[l.direction] ?? l.direction}${l.directionBasis ? ` (${directionBasisLabels[l.directionBasis] ?? l.directionBasis} 기준)` : ''}`
    : null
  const moveIn = l.moveInType === 'DATE' && l.moveInDate
    ? `${l.moveInDate.replaceAll('-', '.')} 이후`
    : l.moveInType ? moveInLabels[l.moveInType] ?? null : null
  const conditions = [yesNo(l.parkingAvailable, '주차 가능', '주차 불가'), yesNo(l.petsAllowed, '반려동물 가능', '반려동물 불가'),
    yesNo(l.moveInRegistration, '전입신고 가능', '전입신고 불가'), yesNo(l.jeonseLoanAvailable, '전세대출 가능', '전세대출 불가')]
    .filter(Boolean).join(' · ')

  const rows: [string, string | null][] = [
    ['유형', [label(propertyTypeLabels, l.propertyType), label(roomStructureLabels, l.roomStructure)].filter(Boolean).join(' · ') || null],
    ['면적', [formatArea(l.areaM2), supply].filter(Boolean).join(' · ') || null],
    ['층', formatFloor(l.floor, l.totalFloors)],
    ['방·욕실', rooms || null],
    ['방향', direction],
    ['난방', l.heatingType ? heatingLabels[l.heatingType] ?? null : null],
    ['사용승인', l.approvalYear === null ? null : `${l.approvalYear}년`],
    ['입주', moveIn],
    ['최소 계약', l.minContractMonths === null ? null : `${l.minContractMonths}개월`],
    ['조건', conditions || null],
  ]
  const shown = rows.filter((row): row is [string, string] => row[1] !== null)
  if (shown.length === 0 && l.options.length === 0) return null

  return (
    <div className="space-y-4">
      {shown.length > 0 && (
        <dl className="grid grid-cols-[5.5rem_1fr] gap-x-3 gap-y-2 text-caption">
          {shown.map(([name, value]) => (
            <div key={name} className="contents">
              <dt className="text-muted-foreground">{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {l.options.length > 0 && (
        <div>
          <p className="mb-2 text-caption text-muted-foreground">옵션</p>
          <ul className="flex flex-wrap gap-2" aria-label="옵션">
            {l.options.map(code => <li key={code} className="rounded-full border px-3 py-1 text-caption">{optionLabels[code] ?? code}</li>)}
          </ul>
        </div>
      )}
    </div>
  )
}
