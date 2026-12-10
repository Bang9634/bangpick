import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { Button } from '@/components/ui/button'
import { boundsParam, MAX_PUBLIC_LISTINGS, type Bounds, type PublicListing } from '@/listings/api'
import {
  activeFilterCount, filterKey, matchesFilters, readFilters, writeFilters, type MapFilters as Filters,
} from '@/listings/filters'
import { kakaoAppKey } from '@/listings/kakao'
import { ListingMap } from '@/listings/ListingMap'
import { ListingDetail, ListingList } from '@/listings/ListingPanel'
import { MapFilters } from '@/listings/MapFilters'
import { usePublicListings } from '@/listings/usePublicListings'

const appKey = kakaoAppKey
/** 키가 없을 때 쓰는 대한민국 전체 범위. 지도 없이 목록과 상세·투어 흐름을 확인할 수 있다. */
const koreaBbox = boundsParam({ minLng: 124.5, minLat: 33, maxLng: 132, maxLat: 38.7 })
/** 첫 응답 전에도 같은 배열을 넘겨 지도(memo)가 다시 그려지지 않게 한다. */
const noListings: PublicListing[] = []

export function MapPage() {
  const [params, setParams] = useSearchParams()
  const selectedId = params.get('listing')?.trim() || null
  const [bbox, setBbox] = useState<string | null>(appKey ? null : koreaBbox)
  const [group, setGroup] = useState<string[] | null>(null)
  const { data: inArea = noListings, error: listError, isFetching } = usePublicListings(bbox)
  // 필터는 주소 쿼리에 담아 새로고침·공유해도 유지한다. 받은 범위 안 매물을 브라우저에서 거른다.
  // 매물 선택(listing)만 바뀔 때는 필터와 거른 배열을 그대로 두어 지도가 다시 그려지지 않게 필터 값으로만 메모한다.
  const filtersKey = filterKey(params)
  const filters = useMemo(() => readFilters(new URLSearchParams(filtersKey)), [filtersKey])
  const filtering = activeFilterCount(filters) > 0
  const listings = useMemo(() => filtering ? inArea.filter(l => matchesFilters(l, filters)) : inArea,
    [inArea, filters, filtering])

  // setParams는 주소가 바뀔 때마다 새로 만들어지므로, 지도에 넘기는 콜백이 바뀌지 않게 최신 값을 ref로 쓴다.
  const setParamsRef = useRef(setParams)
  useEffect(() => { setParamsRef.current = setParams }, [setParams])

  const changeFilters = useCallback((next: Filters) => {
    // 필터를 바꾸면 이전 조건으로 고른 묶음 목록은 닫는다. 열어 둔 매물 상세는 그대로 둔다.
    setGroup(null)
    setParamsRef.current(current => writeFilters(current, next), { replace: true })
  }, [])

  const select = useCallback((listingId: string | null) => {
    setParamsRef.current(current => {
      const next = new URLSearchParams(current)
      if (listingId) next.set('listing', listingId)
      else next.delete('listing')
      return next
    })
  }, [])

  const onBoundsChange = useCallback((bounds: Bounds) => setBbox(boundsParam(bounds)), [])
  const onMapSelect = useCallback((ids: string[]) => {
    if (ids.length === 1) {
      setGroup(null)
      select(ids[0])
    } else {
      setGroup(ids)
      select(null)
    }
  }, [select])

  // 지도를 옮겨 묶음의 매물이 범위를 벗어나면 묶음 목록을 닫는다.
  const grouped = group ? listings.filter(l => group.includes(l.listingId)) : []
  const groupListings = grouped.length > 0 ? grouped : null
  const showPanel = selectedId !== null || groupListings !== null || !appKey
  // 서버가 범위 안 매물을 200개까지만 주므로, 잘렸으면 거른 결과에서도 맞는 매물이 빠졌을 수 있다.
  const truncated = inArea.length >= MAX_PUBLIC_LISTINGS

  return (
    // 공통 내비게이션 높이를 뺀 나머지를 지도 화면이 채운다.
    <div className="flex h-[calc(100svh-var(--spacing-nav))] flex-col">
      {/* 뒤 흐림 효과가 쌓임 맥락을 만들므로, 필터 패널이 아래 지도·목록 위에 보이도록 위로 올린다. */}
      <div className="relative z-20 flex h-13 shrink-0 items-center justify-between gap-3 border-b bg-secondary/80 px-4 backdrop-blur-xl backdrop-saturate-180 sm:px-6">
        <h1 className="text-tagline">지도</h1>
        <div className="flex min-w-0 items-center gap-3">
          {/* 좁은 화면에서는 수식어를 숨겨 결과 수와 확대 안내가 잘리지 않게 한다. */}
          <p className="truncate text-caption text-muted-foreground" aria-live="polite">
            {listError ? <span className="text-destructive">{listError.message}</span>
              : bbox === null ? ''
              : isFetching ? '매물을 찾는 중…'
              : truncated ? (
                <>
                  {filtering ? `${listings.length}개` : `${MAX_PUBLIC_LISTINGS}개 이상`}
                  <span className="hidden sm:inline">{filtering ? ` (공개 매물 ${MAX_PUBLIC_LISTINGS}개 이상 중)` : ''}</span>
                  {' · 지도를 확대하세요'}
                </>
              )
              : filtering ? <><span className="hidden sm:inline">이 지역 공개 매물 </span>{`${inArea.length}개 중 ${listings.length}개`}</>
              : <><span className="hidden sm:inline">이 지역 공개 매물 </span>{`${listings.length}개`}</>}
          </p>
          <MapFilters filters={filters} onChange={changeFilters} />
        </div>
      </div>

      {/* 지도 SDK 내부 z-index가 상단 바의 필터 패널 위로 올라오지 않도록 쌓임 맥락을 가둔다. */}
      <div className="relative isolate flex min-h-0 flex-1 flex-col md:flex-row">
        <div className="min-h-0 flex-1">
          {appKey ? (
            <ListingMap appKey={appKey} listings={listings} onBoundsChange={onBoundsChange} onSelect={onMapSelect} />
          ) : (
            <div className="grid h-full place-items-center bg-secondary p-6 text-center text-caption text-muted-foreground">
              <p>
                카카오맵 키가 설정되지 않아 지도를 표시하지 않습니다.<br />
                <code>VITE_KAKAO_MAP_APP_KEY</code>를 설정하면 지도가 나타납니다. 매물은 목록에서 확인할 수 있습니다.
              </p>
            </div>
          )}
        </div>

        {showPanel && (
          <aside aria-label="매물 정보"
            className="max-h-[55svh] overflow-y-auto rounded-t-lg border-t bg-background px-5 py-4 md:max-h-none md:w-[400px] md:rounded-none md:border-t-0 md:border-l md:px-6 md:py-5">
            {selectedId ? (
              <ListingDetail key={selectedId} listingId={selectedId} onBack={() => select(null)}
                shareHref={`/listings/${encodeURIComponent(selectedId)}`} />
            ) : (
              <>
                <div className="mb-1 flex items-center justify-between">
                  <h2 className="text-tagline">{groupListings ? '이 위치의 매물' : '공개 매물'}</h2>
                  {groupListings && <Button variant="ghost" size="sm" onClick={() => setGroup(null)}>닫기</Button>}
                </div>
                <ListingList listings={groupListings ?? listings} onSelect={select} />
                {!groupListings && listings.length === 0 && !isFetching && (
                  <p className="py-6 text-caption text-muted-foreground">
                    {filtering && inArea.length > 0 ? '조건에 맞는 매물이 없습니다. 필터를 바꿔 보세요.' : '아직 공개된 매물이 없습니다.'}
                  </p>
                )}
              </>
            )}
          </aside>
        )}
      </div>
    </div>
  )
}
