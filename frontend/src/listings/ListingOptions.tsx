import {
  AirVent, Balcony, BedDouble, CarFront, Cctv, CookingPot, DoorClosedLocked, Elevator, Flame, LampDesk,
  Microwave, Package, PhoneCall, Refrigerator, Shirt, Tv, WashingMachine, Wifi, type LucideIcon,
} from 'lucide-react'
import { useId } from 'react'
import { optionLabels } from './format'

// 옵션 코드별 아이콘. 순서는 화면에 보이는 순서(가전 → 가구 → 건물·보안)다. 코드 목록은 계약(결정 0011)과 같다.
const optionIcons: [string, LucideIcon][] = [
  ['REFRIGERATOR', Refrigerator], ['WASHER', WashingMachine], ['AIR_CONDITIONER', AirVent], ['MICROWAVE', Microwave],
  ['INDUCTION', CookingPot], ['GAS_RANGE', Flame], ['TV', Tv], ['BED', BedDouble], ['WARDROBE', Shirt], ['DESK', LampDesk],
  ['INTERNET', Wifi], ['VERANDA', Balcony], ['ELEVATOR', Elevator], ['PARKING_LOT', CarFront], ['DOOR_SECURITY', DoorClosedLocked],
  ['INTERPHONE', PhoneCall], ['CCTV', Cctv],
]
const iconOf = new Map(optionIcons)
const orderOf = new Map(optionIcons.map(([code], index) => [code, index]))

/** 방문자 상세의 옵션. 아이콘 카드로 보여 주고, 모르는 코드는 상자 아이콘과 코드 그대로 둔다. */
export function ListingOptions({ options }: { options: string[] }) {
  const titleId = useId()
  if (options.length === 0) return null
  const sorted = [...options].sort((a, b) => (orderOf.get(a) ?? optionIcons.length) - (orderOf.get(b) ?? optionIcons.length))
  return (
    <section aria-labelledby={titleId}>
      <h3 id={titleId} className="mb-2 text-caption text-muted-foreground">옵션 {options.length}개</h3>
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(4.5rem,1fr))] gap-2">
        {sorted.map(code => {
          const Icon = iconOf.get(code) ?? Package
          return (
            <li key={code} className="flex min-w-0 flex-col items-center gap-1 rounded-sm bg-secondary px-1.5 py-2.5 text-center">
              <Icon aria-hidden className="size-6" strokeWidth={1.5} />
              <span className="w-full text-fine break-keep [overflow-wrap:anywhere]">{optionLabels[code] ?? code}</span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
