import { MapPin, Search, X } from 'lucide-react'
import { useRef, useState, type KeyboardEvent, type SubmitEvent } from 'react'
import { Button } from '@/components/ui/button'

/** 지도를 옮길 검색 결과. level은 카카오맵 확대 레벨(작을수록 가깝다)이다. */
export type PlaceResult = { key: string, name: string, detail: string, lat: number, lng: number, level: number }

const MAX_PLACES = 8

/** 주소("역삼동", "테헤란로 152"). 지역 이름만 맞으면 동네가 보이게, 상세 주소면 가깝게 본다. */
function searchAddress(query: string): Promise<PlaceResult[]> {
  return new Promise((resolve, reject) => {
    new kakao.maps.services.Geocoder().addressSearch(query, (results, status) => {
      if (status === kakao.maps.services.Status.ZERO_RESULT) return resolve([])
      if (status !== kakao.maps.services.Status.OK) return reject(new Error(status))
      resolve(results.map(found => ({
        key: `address:${found.address_name}`,
        name: found.address_name,
        detail: found.road_address?.address_name && found.road_address.address_name !== found.address_name
          ? found.road_address.address_name : '주소',
        lat: Number(found.y),
        lng: Number(found.x),
        level: found.address_type === 'REGION' ? 6 : 3,
      })))
    })
  })
}

/** 장소 이름("강남역", "OO대학교"). */
function searchPlaces(query: string): Promise<PlaceResult[]> {
  return new Promise((resolve, reject) => {
    new kakao.maps.services.Places().keywordSearch(query, (results, status) => {
      if (status === kakao.maps.services.Status.ZERO_RESULT) return resolve([])
      if (status !== kakao.maps.services.Status.OK) return reject(new Error(status))
      resolve(results.map(place => ({
        key: `place:${place.id}`,
        name: place.place_name,
        detail: [place.category_group_name, place.road_address_name || place.address_name].filter(Boolean).join(' · '),
        lat: Number(place.y),
        lng: Number(place.x),
        level: 4,
      })))
    }, { size: MAX_PLACES })
  })
}

type Props = { onPick: (place: PlaceResult) => void }

/**
 * 지도 위 지역 검색. 카카오 주소 검색과 키워드 장소 검색을 함께 써서 주소와 역·학교·건물 이름을 모두 찾는다.
 * 호출 한도를 아끼려고 입력 중에는 검색하지 않고 Enter나 검색 버튼을 누를 때만 호출한다.
 * 결과가 하나면 바로 옮기고, 여럿이면 목록에서 고른다. 매물 위치는 기존 근사 좌표 목록으로만 보여 준다.
 */
export function MapSearch({ onPick }: Props) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<PlaceResult[] | null>(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  /** 앞선 검색의 늦은 응답이 새 결과를 덮지 않게 한다. */
  const sequence = useRef(0)

  const pick = (place: PlaceResult) => {
    setResults(null)
    setMessage('')
    onPick(place)
  }

  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    const keyword = query.trim()
    if (!keyword) return
    const current = ++sequence.current
    setBusy(true)
    setMessage('')
    const [addresses, places] = await Promise.allSettled([searchAddress(keyword), searchPlaces(keyword)])
    if (current !== sequence.current) return
    setBusy(false)
    if (addresses.status === 'rejected' && places.status === 'rejected') {
      setResults(null)
      setMessage('검색하지 못했습니다. 잠시 뒤 다시 시도하세요.')
      return
    }
    // 같은 위치를 가리키는 주소·장소가 겹치면 하나만 남긴다.
    const seen = new Set<string>()
    const found = [
      ...(addresses.status === 'fulfilled' ? addresses.value : []),
      ...(places.status === 'fulfilled' ? places.value : []),
    ].filter(place => {
      const at = `${place.lat.toFixed(5)},${place.lng.toFixed(5)}`
      if (!Number.isFinite(place.lat) || !Number.isFinite(place.lng) || seen.has(at)) return false
      seen.add(at)
      return true
    })
    if (found.length === 0) {
      setResults(null)
      setMessage('검색 결과가 없습니다. 지역·역·학교 이름이나 주소로 검색하세요.')
    } else if (found.length === 1) {
      pick(found[0])
    } else {
      setResults(found)
    }
  }

  const clear = () => {
    sequence.current++
    setQuery('')
    setResults(null)
    setMessage('')
    setBusy(false)
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && (results || message)) {
      event.stopPropagation()
      setResults(null)
      setMessage('')
    }
  }

  return (
    <div onKeyDown={onKeyDown}
      className="absolute top-3 right-3 left-3 z-10 sm:right-auto sm:w-96">
      <form role="search" onSubmit={submit}
        className="flex h-11 items-center gap-1 rounded-full border bg-background/90 pr-1 pl-4 backdrop-blur-xl backdrop-saturate-180">
        <label htmlFor="map-search" className="sr-only">지역 검색</label>
        <input id="map-search" type="search" enterKeyHint="search" autoComplete="off" value={query}
          onChange={event => setQuery(event.target.value)} placeholder="지역, 역, 학교, 주소 검색"
          className="h-full min-w-0 flex-1 bg-transparent text-body outline-none placeholder:text-muted-foreground/70 [&::-webkit-search-cancel-button]:hidden" />
        {query && (
          <Button type="button" variant="ghost" size="icon" aria-label="검색어 지우기" onClick={clear} className="size-9 rounded-full">
            <X aria-hidden className="size-4" />
          </Button>
        )}
        <Button type="submit" size="icon" aria-label="검색" disabled={busy || !query.trim()} className="size-9 rounded-full">
          <Search aria-hidden className="size-4" />
        </Button>
      </form>
      <p aria-live="polite" className="sr-only">
        {busy ? '검색하는 중' : results ? `검색 결과 ${results.length}개` : message}
      </p>
      {message && !results && (
        <p className="mt-2 rounded-lg border bg-background/95 px-4 py-3 text-caption text-muted-foreground backdrop-blur-xl">{message}</p>
      )}
      {results && (
        <ul aria-label="검색 결과" className="mt-2 max-h-[min(50svh,22rem)] overflow-y-auto rounded-lg border bg-background/95 py-1 backdrop-blur-xl">
          {results.map(place => (
            <li key={place.key}>
              <button type="button" onClick={() => pick(place)}
                className="flex w-full items-start gap-3 px-4 py-2.5 text-left hover:bg-secondary focus-visible:bg-secondary focus-visible:outline-none">
                <MapPin aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0">
                  <span className="block truncate text-body">{place.name}</span>
                  <span className="block truncate text-caption text-muted-foreground">{place.detail}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
