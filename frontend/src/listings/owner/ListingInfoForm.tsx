import { lazy, Suspense, useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import { kakaoAppKey } from '../kakao'
import type { PropertyType, RoomStructure, TransactionType } from '../api'
import { propertyTypeLabels, roomStructureLabels, transactionTypeLabels } from '../format'
import type { EditableListing, OwnerListing } from './api'
import { Field, inputClass } from './fields'
import { useUpdateListing } from './hooks'

// 지도 SDK는 위치를 고를 때만 내려받는다.
const LocationPicker = lazy(() => import('./LocationPicker'))

type Draft = {
  title: string; description: string; address: string; regionName: string; latitude: string; longitude: string
  sale: string; deposit: string; rent: string; area: string
  transactionType: TransactionType | ''; propertyType: PropertyType | ''; roomStructure: RoomStructure | ''
}

/** 금액은 만원 단위로 입력받고 원 단위로 저장한다. */
const toManwon = (won: number | null) => (won === null ? '' : String(won / 10_000))
const text = (value: number | null) => (value === null ? '' : String(value))

function draftOf(l: OwnerListing): Draft {
  return {
    title: l.title, description: l.description ?? '', address: l.address ?? '', regionName: l.regionName ?? '',
    latitude: text(l.latitude), longitude: text(l.longitude), sale: toManwon(l.salePriceWon),
    deposit: toManwon(l.depositWon), rent: toManwon(l.monthlyRentWon), area: text(l.areaM2),
    transactionType: l.transactionType ?? '', propertyType: l.propertyType ?? '', roomStructure: l.roomStructure ?? '',
  }
}

type Parsed = { changes: Partial<EditableListing>; error: string | null }

/** 입력값을 검사하고 저장된 값과 다른 필드만 모은다. 빈 칸은 null(값 지우기)로 보낸다. */
function parse(draft: Draft, listing: OwnerListing): Parsed {
  const changes: Partial<EditableListing> = {}
  const str = (value: string) => value.trim() || null
  const num = (value: string) => (value.trim() === '' ? null : Number(value))

  const title = draft.title.trim()
  if (!title) return { changes, error: '제목을 입력하세요.' }
  const sale = num(draft.sale)
  const deposit = num(draft.deposit)
  const rent = num(draft.rent)
  const area = num(draft.area)
  const latitude = num(draft.latitude)
  const longitude = num(draft.longitude)
  for (const [value, label] of [[sale, '매매가'], [deposit, '보증금'], [rent, '월세']] as const) {
    if (value !== null && (!Number.isFinite(value) || value < 0)) return { changes, error: `${label}은 0 이상의 숫자로 입력하세요.` }
  }
  if (area !== null && (!Number.isFinite(area) || area <= 0 || area > 99999.99)) return { changes, error: '면적을 확인하세요.' }
  if ((latitude === null) !== (longitude === null)) return { changes, error: '위도와 경도는 함께 입력하세요.' }
  if (latitude !== null && (!Number.isFinite(latitude) || Math.abs(latitude) > 90)) return { changes, error: '위도는 -90~90 사이로 입력하세요.' }
  if (longitude !== null && (!Number.isFinite(longitude) || Math.abs(longitude) > 180)) return { changes, error: '경도는 -180~180 사이로 입력하세요.' }

  const won = (manwon: number | null) => (manwon === null ? null : Math.round(manwon * 10_000))
  // 이 폼이 다루는 필드만 비교한다. 나머지 상세 항목은 그대로 둔다.
  const next: Partial<EditableListing> = {
    title, description: str(draft.description), address: str(draft.address), regionName: str(draft.regionName),
    latitude, longitude, salePriceWon: won(sale), depositWon: won(deposit), monthlyRentWon: won(rent),
    areaM2: area, transactionType: draft.transactionType || null, propertyType: draft.propertyType || null,
    roomStructure: draft.roomStructure || null,
  }
  for (const key of Object.keys(next) as (keyof EditableListing)[]) {
    if (next[key] !== listing[key]) (changes as Record<string, unknown>)[key] = next[key]
  }
  // 백엔드는 위도·경도를 함께 바꿔야 받는다.
  if ('latitude' in changes || 'longitude' in changes) Object.assign(changes, { latitude, longitude })
  return { changes, error: null }
}

const entries = <T extends string>(labels: Record<T, string>) => Object.entries(labels) as [T, string][]

/** 거래 유형마다 공개에 필요한 가격 칸. 매매는 매매가, 전세는 보증금, 월세·단기임대는 보증금과 월세. */
const priceFields: Record<TransactionType, ('sale' | 'deposit' | 'rent')[]> = {
  SALE: ['sale'], JEONSE: ['deposit'], MONTHLY: ['deposit', 'rent'], SHORT_TERM: ['deposit', 'rent'],
}

export function ListingInfoForm({ listing }: { listing: OwnerListing }) {
  const update = useUpdateListing(listing.listingId)
  const [draft, setDraft] = useState(() => draftOf(listing))
  const [saved, setSaved] = useState(false)
  const set = (patch: Partial<Draft>) => { setDraft(current => ({ ...current, ...patch })); setSaved(false) }
  const { changes, error } = parse(draft, listing)
  // 입력이 잘못돼 바뀐 필드를 계산하지 못해도 고친 내용이 있다는 것은 알려 준다.
  const dirty = JSON.stringify(draft) !== JSON.stringify(draftOf(listing))
  const savable = !error && Object.keys(changes).length > 0
  const locked = listing.status === 'HIDDEN'

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!savable || update.isPending) return
    update.mutate(changes, {
      onSuccess: next => { setDraft(draftOf(next)); setSaved(true) },
    })
  }

  return (
    <form onSubmit={submit} className="space-y-6" aria-label="매물 정보">
      <fieldset disabled={locked} className="space-y-6">
        <Field label="제목" htmlFor="title" required>
          <input id="title" className={inputClass} value={draft.title} maxLength={100}
            onChange={e => set({ title: e.target.value })} />
        </Field>

        <div className="grid gap-6 sm:grid-cols-2">
          <Field label="거래 유형" htmlFor="transactionType" required>
            <select id="transactionType" className={inputClass} value={draft.transactionType}
              onChange={e => set({ transactionType: e.target.value as Draft['transactionType'] })}>
              <option value="">선택하세요</option>
              {entries(transactionTypeLabels).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
            </select>
          </Field>
          <Field label="부동산 유형" htmlFor="propertyType">
            <select id="propertyType" className={inputClass} value={draft.propertyType}
              onChange={e => set({ propertyType: e.target.value as Draft['propertyType'] })}>
              <option value="">선택 안 함</option>
              {entries(propertyTypeLabels).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
            </select>
          </Field>
          {draft.transactionType && priceFields[draft.transactionType].includes('sale') && (
            <Field label="매매가(만원)" htmlFor="sale" required>
              <input id="sale" className={inputClass} inputMode="decimal" value={draft.sale} placeholder="예: 35000"
                onChange={e => set({ sale: e.target.value })} />
            </Field>
          )}
          {draft.transactionType && priceFields[draft.transactionType].includes('deposit') && (
            <Field label="보증금(만원)" htmlFor="deposit" required>
              <input id="deposit" className={inputClass} inputMode="decimal" value={draft.deposit} placeholder="예: 1000"
                onChange={e => set({ deposit: e.target.value })} />
            </Field>
          )}
          {draft.transactionType && priceFields[draft.transactionType].includes('rent') && (
            <Field label="월세(만원)" htmlFor="rent" required>
              <input id="rent" className={inputClass} inputMode="decimal" value={draft.rent} placeholder="예: 60"
                onChange={e => set({ rent: e.target.value })} />
            </Field>
          )}
          {!draft.transactionType && (
            <p className="self-end text-caption text-muted-foreground sm:col-span-2">거래 유형을 고르면 필요한 가격 칸이 나타납니다.</p>
          )}
          <Field label="내부 구조" htmlFor="roomStructure">
            <select id="roomStructure" className={inputClass} value={draft.roomStructure}
              onChange={e => set({ roomStructure: e.target.value as Draft['roomStructure'] })}>
              <option value="">선택 안 함</option>
              {entries(roomStructureLabels).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
            </select>
          </Field>
          <Field label="전용 면적(㎡)" htmlFor="area">
            <input id="area" className={inputClass} inputMode="decimal" value={draft.area} placeholder="예: 23.5"
              onChange={e => set({ area: e.target.value })} />
          </Field>
        </div>

        <div className="space-y-6 rounded-lg bg-secondary p-5">
          <p className="text-caption text-muted-foreground">
            상세 주소와 정확한 위치는 나만 볼 수 있습니다. 방문자 지도에는 약 1km 범위의 근사 위치와 지역명만 보입니다.
          </p>
          <Field label="상세 주소" htmlFor="address" required>
            <input id="address" className={inputClass} value={draft.address} maxLength={200}
              placeholder="예: 서울 중구 세종대로 110" onChange={e => set({ address: e.target.value })} />
          </Field>
          <Field label="지역명" htmlFor="regionName" required hint="방문자에게 보이는 지역 이름입니다. 예: 서울 중구 태평로1가">
            <input id="regionName" className={inputClass} value={draft.regionName} maxLength={100}
              onChange={e => set({ regionName: e.target.value })} />
          </Field>
          {kakaoAppKey && (
            <Suspense fallback={<p className="text-caption text-muted-foreground">지도를 불러오는 중…</p>}>
              <LocationPicker appKey={kakaoAppKey} address={draft.address}
                position={draft.latitude && draft.longitude ? { lat: Number(draft.latitude), lng: Number(draft.longitude) } : null}
                onPick={({ lat, lng, regionName }) => set({
                  latitude: lat.toFixed(6), longitude: lng.toFixed(6),
                  ...(regionName && !draft.regionName.trim() ? { regionName } : {}),
                })} />
            </Suspense>
          )}
          <div className="grid gap-6 sm:grid-cols-2">
            <Field label="위도" htmlFor="latitude" required>
              <input id="latitude" className={inputClass} inputMode="decimal" value={draft.latitude}
                onChange={e => set({ latitude: e.target.value })} />
            </Field>
            <Field label="경도" htmlFor="longitude" required>
              <input id="longitude" className={inputClass} inputMode="decimal" value={draft.longitude}
                onChange={e => set({ longitude: e.target.value })} />
            </Field>
          </div>
          {!kakaoAppKey && (
            <p className="text-fine text-muted-foreground">카카오맵 키가 없어 지도에서 위치를 고를 수 없습니다. 위도·경도를 직접 입력하세요.</p>
          )}
        </div>

        <Field label="설명" htmlFor="description" hint="최대 2000자">
          <textarea id="description" className={`${inputClass} h-32 resize-y py-2.5`} value={draft.description}
            maxLength={2000} onChange={e => set({ description: e.target.value })} />
        </Field>
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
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
