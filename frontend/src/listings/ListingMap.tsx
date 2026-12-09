import { memo, useCallback, useEffect, useRef } from 'react'
import { Map, MapMarker, MarkerClusterer, useKakaoLoader } from 'react-kakao-maps-sdk'
import type { Bounds, PublicListing } from './api'

/** 첫 화면은 서울 시청 부근. 매물 위치는 근사 좌표라 같은 칸의 매물은 한 점에 겹친다. */
const initialCenter = { lat: 37.5665, lng: 126.978 }
/** 일반 지도의 가장 가까운 확대 레벨. 여기서는 더 확대할 수 없다. */
const closestLevel = 1

type Props = {
  appKey: string
  listings: PublicListing[]
  onBoundsChange: (bounds: Bounds) => void
  onSelect: (listingIds: string[]) => void
}

function boundsOf(map: kakao.maps.Map): Bounds {
  const bounds = map.getBounds()
  const sw = bounds.getSouthWest()
  const ne = bounds.getNorthEast()
  return { minLng: sw.getLng(), minLat: sw.getLat(), maxLng: ne.getLng(), maxLat: ne.getLat() }
}

type MarkerProps = {
  listing: PublicListing
  register: (marker: kakao.maps.Marker, listing: PublicListing) => void
  onSelect: (listingIds: string[]) => void
}

/** 마커마다 클릭 콜백이 매 렌더 새로 만들어지면 SDK가 리스너를 다시 등록하므로 따로 메모한다. */
const ListingMarker = memo(function ListingMarker({ listing, register, onSelect }: MarkerProps) {
  const select = useCallback(() => onSelect([listing.listingId]), [listing.listingId, onSelect])
  const create = useCallback((marker: kakao.maps.Marker) => register(marker, listing), [listing, register])
  return (
    <MapMarker
      position={{ lat: listing.approxLatitude, lng: listing.approxLongitude }}
      title={listing.title}
      onCreate={create}
      onClick={select}
    />
  )
})

export const ListingMap = memo(function ListingMap({ appKey, listings, onBoundsChange, onSelect }: Props) {
  // 키는 브라우저에 노출되는 값이며, 카카오 콘솔에 등록한 도메인에서만 동작한다.
  const [loading, error] = useKakaoLoader({
    appkey: appKey, libraries: ['clusterer'], url: 'https://dapi.kakao.com/v2/maps/sdk.js',
  })
  const mapRef = useRef<kakao.maps.Map | null>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  // 클러스터의 마커에서 원래 매물을 찾는다. SDK가 돌려주는 좌표는 투영 변환 오차가 있어 좌표로 되짚지 않는다.
  const markerListings = useRef(new WeakMap<kakao.maps.Marker, PublicListing>())
  const latest = useRef({ onBoundsChange, onSelect })
  useEffect(() => { latest.current = { onBoundsChange, onSelect } })

  const register = useCallback((marker: kakao.maps.Marker, listing: PublicListing) => {
    markerListings.current.set(marker, listing)
  }, [])
  const select = useCallback((ids: string[]) => latest.current.onSelect(ids), [])
  const reportBounds = useCallback((map: kakao.maps.Map) => latest.current.onBoundsChange(boundsOf(map)), [])

  const handleCreate = useCallback((map: kakao.maps.Map) => {
    // StrictMode나 재마운트로 지도가 새로 만들어지면 이전 인스턴스는 버려지므로 항상 최신 인스턴스를 쓴다.
    if (mapRef.current === map) return
    mapRef.current = map
    reportBounds(map)
  }, [reportBounds])

  /**
   * 마커가 서로 다른 칸에 있고 더 확대할 수 있으면 한 단계 확대한다. 모두 같은 칸이면 확대해도
   * 갈라지지 않으므로 그 칸의 매물 목록을 보여 준다.
   */
  const handleClusterClick = useCallback((clusterer: kakao.maps.MarkerClusterer, cluster: kakao.maps.Cluster) => {
    const found = cluster.getMarkers()
      .map(marker => markerListings.current.get(marker as kakao.maps.Marker))
      .filter((listing): listing is PublicListing => listing !== undefined)
    if (found.length === 0) return
    const sameCell = found.every(l => l.approxLatitude === found[0].approxLatitude
      && l.approxLongitude === found[0].approxLongitude)
    const map = clusterer.getMap() ?? mapRef.current
    if (!sameCell && map && map.getLevel() > closestLevel) {
      map.setLevel(map.getLevel() - 1, { anchor: cluster.getCenter() })
      return
    }
    select(found.map(l => l.listingId))
  }, [select])

  // 패널이 열리고 닫히면 창 크기는 그대로인 채 지도 영역만 바뀐다. SDK는 이 경우를 알지 못한다.
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const observer = new ResizeObserver(() => {
      const map = mapRef.current
      if (!map) return
      map.relayout()
      reportBounds(map)
    })
    observer.observe(host)
    return () => observer.disconnect()
  }, [loading, reportBounds])

  if (error) {
    return (
      <div className="grid h-full place-items-center p-6 text-center text-sm text-muted-foreground">
        지도를 불러오지 못했습니다. 카카오맵 JavaScript 키와, 카카오 콘솔에 현재 주소의 도메인이 등록됐는지 확인하세요.
      </div>
    )
  }
  if (loading) {
    return <div className="grid h-full place-items-center text-sm text-muted-foreground">지도를 불러오는 중…</div>
  }

  return (
    <div ref={hostRef} className="size-full">
      <Map center={initialCenter} level={7} className="size-full" onCreate={handleCreate} onIdle={reportBounds}>
        <MarkerClusterer averageCenter minLevel={1} disableClickZoom onClusterclick={handleClusterClick}>
          {listings.map(listing => (
            <ListingMarker key={listing.listingId} listing={listing} register={register} onSelect={select} />
          ))}
        </MarkerClusterer>
      </Map>
    </div>
  )
})
