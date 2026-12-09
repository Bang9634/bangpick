import { useCallback, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { Button } from '@/components/ui/button'
import { boundsParam, MAX_PUBLIC_LISTINGS, type Bounds } from '@/listings/api'
import { ListingMap } from '@/listings/ListingMap'
import { ListingDetail, ListingList } from '@/listings/ListingPanel'
import { usePublicListings } from '@/listings/usePublicListings'

const appKey = import.meta.env.VITE_KAKAO_MAP_APP_KEY?.trim() ?? ''
/** 키가 없을 때 쓰는 대한민국 전체 범위. 지도 없이 목록과 상세·투어 흐름을 확인할 수 있다. */
const koreaBbox = boundsParam({ minLng: 124.5, minLat: 33, maxLng: 132, maxLat: 38.7 })

export function MapPage() {
  const [params, setParams] = useSearchParams()
  const selectedId = params.get('listing')?.trim() || null
  const [bbox, setBbox] = useState<string | null>(appKey ? null : koreaBbox)
  const [group, setGroup] = useState<string[] | null>(null)
  const { data: listings = [], error: listError, isFetching } = usePublicListings(bbox)

  const select = useCallback((listingId: string | null) => {
    setParams(current => {
      const next = new URLSearchParams(current)
      if (listingId) next.set('listing', listingId)
      else next.delete('listing')
      return next
    })
  }, [setParams])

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
  const truncated = listings.length >= MAX_PUBLIC_LISTINGS

  return (
    <div className="flex h-svh flex-col">
      <header className="flex items-center justify-between gap-3 border-b px-4 py-2">
        <Link to="/" className="font-bold text-primary">bangpick</Link>
        <p className="text-sm text-muted-foreground" aria-live="polite">
          {listError ? listError.message
            : bbox === null ? ''
            : isFetching ? '매물을 찾는 중…'
            : truncated ? `공개 매물 ${MAX_PUBLIC_LISTINGS}개 이상 · 지도를 확대해 보세요`
            : `이 지역 공개 매물 ${listings.length}개`}
        </p>
      </header>

      <div className="relative flex min-h-0 flex-1 flex-col md:flex-row">
        <div className="min-h-0 flex-1">
          {appKey ? (
            <ListingMap appKey={appKey} listings={listings} onBoundsChange={onBoundsChange} onSelect={onMapSelect} />
          ) : (
            <div className="grid h-full place-items-center p-6 text-center text-sm text-muted-foreground">
              <p>
                카카오맵 키가 설정되지 않아 지도를 표시하지 않습니다.<br />
                <code>VITE_KAKAO_MAP_APP_KEY</code>를 설정하면 지도가 나타납니다. 매물은 목록에서 확인할 수 있습니다.
              </p>
            </div>
          )}
        </div>

        {showPanel && (
          <aside aria-label="매물 정보"
            className="max-h-[55svh] overflow-y-auto border-t bg-background p-4 md:max-h-none md:w-96 md:border-t-0 md:border-l">
            {selectedId ? (
              <ListingDetail key={selectedId} listingId={selectedId} onBack={() => select(null)} />
            ) : (
              <>
                <div className="mb-2 flex items-center justify-between">
                  <h2 className="font-semibold">{groupListings ? '이 위치의 매물' : '공개 매물'}</h2>
                  {groupListings && <Button variant="ghost" size="sm" onClick={() => setGroup(null)}>닫기</Button>}
                </div>
                <ListingList listings={groupListings ?? listings} onSelect={select} />
                {!groupListings && listings.length === 0 && !isFetching && (
                  <p className="text-sm text-muted-foreground">아직 공개된 매물이 없습니다.</p>
                )}
              </>
            )}
          </aside>
        )}
      </div>
    </div>
  )
}
