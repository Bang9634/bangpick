import { SlidersHorizontal, X } from 'lucide-react'
import { useEffect, useId, useRef, useState, type FocusEvent, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import {
  activeFilterCount, DEALS, EMPTY_FILTERS, PRICE_STEPS, RENT_STEPS, rentApplies, TYPES, type MapFilters as Filters,
} from './filters'
import { formatWon, propertyTypeLabels, transactionTypeLabels } from './format'

type Props = {
  filters: Filters
  onChange: (filters: Filters) => void
}

/**
 * 지도 상단의 필터 버튼과 펼침 패널. 바꾸는 즉시 적용한다. 패널은 버튼·닫기·Esc·바깥 클릭·포커스가 밖으로
 * 나갈 때 닫힌다. 모달이 아니므로 포커스를 가두지 않는다.
 */
export function MapFilters({ filters, onChange }: Props) {
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const titleId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const count = activeFilterCount(filters)
  const rentUsable = rentApplies(filters.deals)

  const close = (returnFocus: boolean) => {
    setOpen(false)
    if (returnFocus) buttonRef.current?.focus()
  }

  // 열면 패널 안 첫 조작 요소로 포커스를 옮긴다.
  useEffect(() => {
    if (open) panelRef.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus()
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      // 포커스가 필터 안에 있을 때만 닫고 버튼으로 돌려준다. 다른 곳에서 누른 Esc는 가로채지 않는다.
      if (event.key !== 'Escape' || !rootRef.current?.contains(document.activeElement)) return
      setOpen(false)
      buttonRef.current?.focus()
    }
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onPointer)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onPointer)
    }
  }, [open])

  // Tab으로 필터 밖(검색창 등)으로 나가면 패널이 그 위를 덮지 않게 닫는다.
  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null
    if (open && next && !rootRef.current?.contains(next)) setOpen(false)
  }

  const toggle = <T extends string>(list: T[], code: T) =>
    list.includes(code) ? list.filter(item => item !== code) : [...list, code]

  return (
    <div ref={rootRef} className="relative" onBlur={onBlur}>
      <Button ref={buttonRef} variant={count > 0 ? 'default' : 'outline'} size="sm" aria-haspopup="dialog"
        aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={() => setOpen(value => !value)}>
        <SlidersHorizontal aria-hidden />
        필터{count > 0 && <span className="sr-only"> {count}개 적용 중</span>}
        {count > 0 && <span aria-hidden className="ml-0.5 tabular-nums">{count}</span>}
      </Button>

      {open && (
        // 상단 바가 이미 뒤 흐림을 쓰고 있어 그 안에서는 흐림이 겹쳐 적용되지 않으므로, 패널은 불투명 배경을 쓴다.
        <div ref={panelRef} id={panelId} role="dialog" aria-labelledby={titleId}
          className="absolute top-full right-0 z-30 mt-2 max-h-[calc(100svh-var(--spacing-nav)-4.5rem)] w-[min(22rem,calc(100vw-2rem))] overflow-y-auto overscroll-contain rounded-lg border bg-background p-4">
          <div className="flex items-center justify-between">
            <h2 id={titleId} className="text-body font-semibold">매물 필터</h2>
            <Button variant="ghost" size="icon-sm" aria-label="필터 닫기" onClick={() => close(true)}>
              <X aria-hidden />
            </Button>
          </div>

          <ChipGroup label="거래 유형">
            {DEALS.map((code, index) => (
              <Chip key={code} autoFocus={index === 0} pressed={filters.deals.includes(code)}
                onClick={() => onChange({ ...filters, deals: toggle(filters.deals, code) })}>
                {transactionTypeLabels[code]}
              </Chip>
            ))}
          </ChipGroup>

          <ChipGroup label="부동산 유형">
            {TYPES.map(code => (
              <Chip key={code} pressed={filters.types.includes(code)}
                onClick={() => onChange({ ...filters, types: toggle(filters.types, code) })}>
                {propertyTypeLabels[code]}
              </Chip>
            ))}
          </ChipGroup>

          <LimitSelect label="보증금·매매가" hint="매매는 매매가, 나머지는 보증금 기준" steps={PRICE_STEPS}
            value={filters.maxPriceWon} onChange={maxPriceWon => onChange({ ...filters, maxPriceWon })} />
          <LimitSelect label="월세" steps={RENT_STEPS} disabled={!rentUsable}
            hint={rentUsable ? '월세·단기임대에만 적용하고 매매·전세 매물은 그대로 둡니다' : '거래 유형에서 월세나 단기임대를 고르면 쓸 수 있습니다'}
            value={filters.maxRentWon} onChange={maxRentWon => onChange({ ...filters, maxRentWon })} />

          <div className="mt-4 flex items-center justify-between gap-3 border-t pt-3">
            <p className="text-caption text-muted-foreground">유형을 고르면 입력하지 않은 매물은 빠집니다.</p>
            {/* 누르는 즉시 비활성이 되면 포커스가 사라지므로, 초기화한 뒤 첫 칩으로 옮긴다. */}
            <Button variant="ghost" size="sm" disabled={count === 0} onClick={() => {
              onChange(EMPTY_FILTERS)
              panelRef.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus()
            }}>초기화</Button>
          </div>
        </div>
      )}
    </div>
  )
}

function ChipGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <fieldset className="mt-4">
      <legend className="text-caption font-semibold">{label}</legend>
      <div className="mt-2 flex flex-wrap gap-2">{children}</div>
    </fieldset>
  )
}

/** 터치 기기에서도 누르기 쉽게 높이를 40px로 둔다. */
function Chip({ pressed, onClick, autoFocus, children }: {
  pressed: boolean
  onClick: () => void
  autoFocus?: boolean
  children: ReactNode
}) {
  return (
    <button type="button" aria-pressed={pressed} onClick={onClick} data-autofocus={autoFocus ? '' : undefined}
      className={cn('h-10 rounded-full border px-4 text-caption transition-colors',
        pressed ? 'border-primary bg-primary text-primary-foreground' : 'bg-background text-ink hover:bg-secondary')}>
      {children}
    </button>
  )
}

function LimitSelect({ label, hint, steps, value, disabled = false, onChange }: {
  label: string
  hint: string
  steps: readonly number[]
  value: number | null
  disabled?: boolean
  onChange: (value: number | null) => void
}) {
  const id = useId()
  return (
    <div className="mt-4">
      <label htmlFor={id} className="text-caption font-semibold">{label} 상한</label>
      <p id={`${id}-hint`} className="text-caption text-muted-foreground">{hint}</p>
      {/* 등록자 폼 입력칸(listings/owner/fields.tsx의 inputClass)과 같은 모양을 쓴다. */}
      <select id={id} aria-describedby={`${id}-hint`} value={value ?? ''} disabled={disabled}
        onChange={event => onChange(event.target.value === '' ? null : Number(event.target.value))}
        className="mt-1.5 h-11 w-full rounded-sm border border-input bg-background px-3.5 text-body outline-none transition-colors focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-ring/30 disabled:opacity-50">
        <option value="">제한 없음</option>
        {steps.map(won => <option key={won} value={won}>{formatWon(won)} 이하</option>)}
      </select>
    </div>
  )
}
