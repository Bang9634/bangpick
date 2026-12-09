import { lazy, Suspense, useState, type FormEvent, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { kakaoAppKey } from '../kakao'
import type { TransactionType } from '../api'
import {
  directionBasisLabels, directionLabels, feeItemLabels, heatingLabels, moveInLabels, optionLabels, propertyTypeLabels,
  roomStructureLabels, transactionTypeLabels,
} from '../format'
import type { OwnerListing } from './api'
import { Field, inputClass } from './fields'
import { useUpdateListing } from './hooks'
import { draftOf, fieldSpecs, parseDraft, priceFieldsOf, type Draft, type FieldKey } from './listingFields'

// 지도 SDK는 위치를 고를 때만 내려받는다.
const LocationPicker = lazy(() => import('./LocationPicker'))

const publicationKeys = new Set<FieldKey>(['title', 'address', 'regionName', 'latitude', 'longitude', 'transactionType',
  'salePriceWon', 'depositWon', 'monthlyRentWon'])

export function ListingInfoForm({ listing }: { listing: OwnerListing }) {
  const update = useUpdateListing(listing.listingId)
  const [draft, setDraft] = useState(() => draftOf(listing))
  const [saved, setSaved] = useState(false)
  const set = (patch: Partial<Draft>) => { setDraft(current => ({ ...current, ...patch })); setSaved(false) }
  const { changes, error } = parseDraft(draft, listing)
  // 입력이 잘못돼 바뀐 필드를 계산하지 못해도 고친 내용이 있다는 것은 알려 준다.
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(listing))
  const savable = !error && Object.keys(changes).length > 0
  const locked = listing.status === 'HIDDEN'
  const transaction = draft.transactionType as TransactionType | ''

  const text = (key: FieldKey) => draft[key] as string
  const props = { draft, set }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!savable || update.isPending) return
    update.mutate(changes, { onSuccess: next => { setDraft(draftOf(next)); setSaved(true) } })
  }

  return (
    <form onSubmit={submit} className="space-y-10" aria-label="매물 정보">
      <fieldset disabled={locked} className="space-y-10">
        <Group title="기본 정보">
          <TextInput {...props} name="title" wide />
          <Select {...props} name="transactionType" labels={transactionTypeLabels} placeholder="선택하세요" />
          <Select {...props} name="propertyType" labels={propertyTypeLabels} />
          {transaction && priceFieldsOf[transaction].map(key => <NumberInput key={key} {...props} name={key} unit="만원" />)}
          {!transaction && <p className="self-end text-caption text-muted-foreground">거래 유형을 고르면 필요한 가격 칸이 나타납니다.</p>}
        </Group>

        <Group title="방 정보">
          <Select {...props} name="roomStructure" labels={roomStructureLabels} />
          <NumberInput {...props} name="areaM2" unit="㎡" />
          <NumberInput {...props} name="supplyAreaM2" unit="㎡" />
          <NumberInput {...props} name="roomCount" unit="개" />
          <NumberInput {...props} name="bathroomCount" unit="개" />
          <NumberInput {...props} name="floor" unit="층" hint="지하는 -1처럼 입력하세요." />
          <NumberInput {...props} name="totalFloors" unit="층" />
          <Select {...props} name="direction" labels={directionLabels} />
          <Select {...props} name="directionBasis" labels={directionBasisLabels} />
          <Select {...props} name="heatingType" labels={heatingLabels} />
          <Field label={fieldSpecs.approvalDate.label} htmlFor="approvalDate" hint="방문자에게는 연도만 보입니다.">
            <input id="approvalDate" type="date" min="1000-01-01" max="9999-12-31" aria-describedby="approvalDate-hint"
              className={inputClass} value={text('approvalDate')}
              onChange={e => set({ approvalDate: e.target.value })} />
          </Field>
        </Group>

        <Group title="관리비">
          <NumberInput {...props} name="maintenanceFeeWon" unit="만원" hint="관리비가 없으면 0을 입력하세요." />
          <Checkboxes {...props} name="maintenanceIncluded" labels={feeItemLabels} />
        </Group>

        <Group title="입주·계약 조건">
          <Select {...props} name="moveInType" labels={moveInLabels} />
          {draft.moveInType === 'DATE' && (
            <Field label={fieldSpecs.moveInDate.label} htmlFor="moveInDate">
              <input id="moveInDate" type="date" min="1000-01-01" max="9999-12-31" className={inputClass}
                value={text('moveInDate')}
                onChange={e => set({ moveInDate: e.target.value })} />
            </Field>
          )}
          <NumberInput {...props} name="minContractMonths" unit="개월" />
          <Toggle {...props} name="parkingAvailable" />
          <Toggle {...props} name="petsAllowed" />
          <Toggle {...props} name="moveInRegistration" />
          <Toggle {...props} name="jeonseLoanAvailable" />
        </Group>

        <Group title="옵션">
          <Checkboxes {...props} name="options" labels={optionLabels} />
        </Group>

        <div className="space-y-6 rounded-lg bg-secondary p-5">
          <p className="text-caption text-muted-foreground">
            상세 주소·동호수·건물명과 정확한 위치는 나만 볼 수 있습니다. 방문자 지도에는 약 1km 범위의 근사 위치와 지역명만 보입니다.
          </p>
          <div className="grid gap-6 sm:grid-cols-2">
            <TextInput {...props} name="address" wide placeholder="예: 서울 중구 세종대로 110" />
            <TextInput {...props} name="addressDetail" placeholder="예: 101동 1203호" />
            <TextInput {...props} name="buildingName" />
            <TextInput {...props} name="regionName" wide hint="방문자에게 보이는 지역 이름입니다. 예: 서울 중구 태평로1가" />
          </div>
          {kakaoAppKey && (
            <Suspense fallback={<p className="text-caption text-muted-foreground">지도를 불러오는 중…</p>}>
              <LocationPicker appKey={kakaoAppKey} address={text('address')}
                position={text('latitude') && text('longitude') ? { lat: Number(text('latitude')), lng: Number(text('longitude')) } : null}
                onPick={({ lat, lng, regionName }) => set({
                  latitude: lat.toFixed(6), longitude: lng.toFixed(6),
                  ...(regionName && !text('regionName').trim() ? { regionName } : {}),
                })} />
            </Suspense>
          )}
          <div className="grid gap-6 sm:grid-cols-2">
            <NumberInput {...props} name="latitude" />
            <NumberInput {...props} name="longitude" />
          </div>
          {!kakaoAppKey && (
            <p className="text-fine text-muted-foreground">카카오맵 키가 없어 지도에서 위치를 고를 수 없습니다. 위도·경도를 직접 입력하세요.</p>
          )}
        </div>

        <Field label={fieldSpecs.description.label} htmlFor="description" hint="최대 2000자">
          <textarea id="description" className={`${inputClass} h-32 resize-y py-2.5`} value={text('description')}
            maxLength={2000} onChange={e => set({ description: e.target.value })} />
        </Field>
      </fieldset>

      <div className="sticky bottom-0 -mx-6 flex flex-wrap items-center gap-3 border-t bg-background/90 px-6 py-3 backdrop-blur-xl">
        <Button type="submit" disabled={locked || !savable || update.isPending}>
          {update.isPending ? '저장하는 중…' : '정보 저장'}
        </Button>
        {dirty && !update.isPending && <Button type="button" variant="ghost" onClick={() => setDraft(draftOf(listing))}>되돌리기</Button>}
        <p aria-live="polite" className="text-caption">
          {error && dirty ? <span className="text-destructive">{error}</span>
            : update.error ? <span className="text-destructive">{update.error.message}</span>
            : saved && !dirty ? <span className="text-success">저장했습니다.</span>
            : dirty ? <span className="text-muted-foreground">저장하지 않은 변경이 있습니다.</span> : null}
        </p>
      </div>
    </form>
  )
}

type InputProps = { draft: Draft; set: (patch: Partial<Draft>) => void; name: FieldKey; hint?: string; wide?: boolean }

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-4">
      <h3 className="text-body font-semibold">{title}</h3>
      <div className="grid gap-6 sm:grid-cols-2">{children}</div>
    </section>
  )
}

function TextInput({ draft, set, name, hint, wide, placeholder }: InputProps & { placeholder?: string }) {
  const spec = fieldSpecs[name]
  return (
    <div className={cn(wide && 'sm:col-span-2')}>
      <Field label={spec.label} htmlFor={name} hint={hint} required={publicationKeys.has(name)}>
        <input id={name} className={inputClass} value={draft[name] as string} placeholder={placeholder}
          aria-describedby={hint ? `${name}-hint` : undefined}
          maxLength={'maxLength' in spec ? spec.maxLength : undefined} onChange={e => set({ [name]: e.target.value })} />
      </Field>
    </div>
  )
}

function NumberInput({ draft, set, name, hint, unit }: InputProps & { unit?: string }) {
  const spec = fieldSpecs[name]
  return (
    <Field label={unit ? `${spec.label}(${unit})` : spec.label} htmlFor={name} hint={hint} required={publicationKeys.has(name)}>
      {/* iOS의 숫자 키패드(decimal)에는 마이너스가 없어 음수(지하층·남반구 좌표)를 받는 칸은 일반 키보드를 쓴다. */}
      <input id={name} className={inputClass} value={draft[name] as string}
        inputMode={'min' in spec && (spec.min as number) < 0 ? 'text' : 'decimal'}
        aria-describedby={hint ? `${name}-hint` : undefined} onChange={e => set({ [name]: e.target.value })} />
    </Field>
  )
}

function Select({ draft, set, name, hint, labels, placeholder = '선택 안 함' }: InputProps & { labels: Record<string, string>; placeholder?: string }) {
  return (
    <Field label={fieldSpecs[name].label} htmlFor={name} hint={hint} required={publicationKeys.has(name)}>
      <select id={name} className={inputClass} value={draft[name] as string} aria-describedby={hint ? `${name}-hint` : undefined}
        onChange={e => set({ [name]: e.target.value })}>
        <option value="">{placeholder}</option>
        {Object.entries(labels).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </select>
    </Field>
  )
}

/** 예·아니요와 "미확인"을 구분한다. 미확인은 방문자에게 표시하지 않는다. 네이티브 라디오라 방향키로 고를 수 있다. */
function Toggle({ draft, set, name }: InputProps) {
  const value = draft[name] as string
  const choices: [string, string][] = [['', '미확인'], ['true', '가능'], ['false', '불가']]
  return (
    <fieldset className="space-y-1.5">
      <legend className="text-caption font-semibold">{fieldSpecs[name].label}</legend>
      <div className="inline-flex rounded-full border p-0.5 has-disabled:opacity-50">
        {choices.map(([choice, text]) => (
          <label key={choice || 'unknown'}
            className={cn('relative inline-flex h-9 cursor-pointer items-center rounded-full px-4 text-caption transition-colors has-focus-visible:outline-2 has-focus-visible:outline-ring',
              value === choice ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground')}>
            <input type="radio" name={name} value={choice} checked={value === choice} className="sr-only"
              onChange={() => set({ [name]: choice })} />
            {text}
          </label>
        ))}
      </div>
    </fieldset>
  )
}

function Checkboxes({ draft, set, name, labels }: InputProps & { labels: Record<string, string> }) {
  const selected = draft[name] as string[]
  const toggle = (code: string) => set({ [name]: selected.includes(code) ? selected.filter(c => c !== code) : [...selected, code] })
  return (
    <fieldset className="sm:col-span-2">
      <legend className="mb-2 text-caption font-semibold">{fieldSpecs[name].label}</legend>
      <div className="flex flex-wrap gap-2">
        {Object.entries(labels).map(([code, text]) => {
          const on = selected.includes(code)
          return (
            <button key={code} type="button" aria-pressed={on} onClick={() => toggle(code)}
              className={cn('h-9 rounded-full border px-3.5 text-caption transition-colors',
                on ? 'border-primary bg-primary/10 text-link' : 'text-muted-foreground hover:text-foreground')}>
              {text}
            </button>
          )
        })}
      </div>
    </fieldset>
  )
}
