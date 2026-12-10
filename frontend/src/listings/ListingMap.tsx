import { LoaderCircle, LocateFixed } from 'lucide-react'
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { CustomOverlayMap, Map, MapMarker, MarkerClusterer } from 'react-kakao-maps-sdk'
import { useKakaoMapSdk } from './kakao'
import type { Bounds, PublicListing } from './api'
import { MapSearch, type PlaceResult } from './MapSearch'

/**
 * 첫 화면은 서울 시청 부근이고, 위치 권한을 받으면 사용자 현재 위치로 옮긴다. 매물 위치는 근사 좌표라 같은 칸의
 * 매물은 한 점에 겹친다.
 */
const initialCenter = { lat: 37.5665, lng: 126.978 }
/** 현재 위치로 옮길 때의 확대 레벨. 동네 몇 개가 보이는 정도다. */
const nearbyLevel = 6
/** 일반 지도의 가장 가까운 확대 레벨. 여기서는 더 확대할 수 없다. */
const closestLevel = 1

/*
 * 카카오 기본 핀·클러스터(하늘색·노란색 원) 대신 DESIGN.md의 단일 강조색(Action Blue #0066cc)과 흰 테두리를 쓴다.
 * SDK가 마커 이미지와 클러스터 스타일을 DOM 밖 값으로 받으므로 토큰 값을 여기 적는다(index.css --primary와 같다).
 */
const ACTION_BLUE = '#0066cc'
const pinSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="36" viewBox="0 0 28 36">`
  + `<path d="M14 1C6.8 1 1 6.7 1 13.8 1 23.4 14 35 14 35s13-11.6 13-21.2C27 6.7 21.2 1 14 1z" fill="${ACTION_BLUE}" stroke="#fff" stroke-width="2"/>`
  + `<circle cx="14" cy="13.5" r="4.5" fill="#fff"/></svg>`
/** 핀 끝(아래 가운데)이 근사 좌표를 가리킨다. 렌더마다 새 객체면 SDK가 이미지를 다시 만들므로 모듈에 둔다. */
const markerImage = {
  src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(pinSvg)}`,
  size: { width: 28, height: 36 },
  options: { offset: { x: 14, y: 35 } },
}
function clusterStyle(size: number) {
  return {
    width: `${size}px`, height: `${size}px`, lineHeight: `${size - 4}px`, borderRadius: '50%', border: '2px solid #fff',
    background: ACTION_BLUE, color: '#fff', textAlign: 'center', fontSize: '14px', fontWeight: '600',
  }
}
/** 매물 10개 미만, 10~49개, 50개 이상에서 원 크기를 키운다. */
const clusterStyles = [clusterStyle(36), clusterStyle(44), clusterStyle(52)]
const clusterCalculator = [10, 50]
const geolocationOptions: PositionOptions = { timeout: 10_000, maximumAge: 10 * 60_000 }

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
      image={markerImage}
      onCreate={create}
      onClick={select}
    />
  )
})

export const ListingMap = memo(function ListingMap({ appKey, listings, onBoundsChange, onSelect }: Props) {
  const [loading, error] = useKakaoMapSdk(appKey)
  const mapRef = useRef<kakao.maps.Map | null>(null)
  const hostRef = useRef<HTMLDivElement>(null)
  // 클러스터의 마커에서 원래 매물을 찾는다. SDK가 돌려주는 좌표는 투영 변환 오차가 있어 좌표로 되짚지 않는다.
  const markerListings = useRef(new WeakMap<kakao.maps.Marker, PublicListing>())
  /** 사용자가 지도를 직접 옮기거나 검색했는지. 그 뒤에 현재 위치 응답이 늦게 와도 지도를 빼앗지 않는다. */
  const moved = useRef(false)
  const [here, setHere] = useState<{ lat: number, lng: number } | null>(null)
  const [locating, setLocating] = useState(false)
  const [locateMessage, setLocateMessage] = useState('')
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
    // 현재 위치는 브라우저에서만 쓰고 서버에는 보내지 않는다(서버에는 지금처럼 지도 범위만 간다). 권한을 거부하거나
    // 실패하면 기본 위치에 머문다. 기다리는 동안에도 지도를 쓸 수 있도록 응답이 오면 그때 옮긴다.
    if (!('geolocation' in navigator)) return
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (mapRef.current !== map) return
      setHere({ lat: coords.latitude, lng: coords.longitude })
      if (moved.current) return
      map.setLevel(nearbyLevel)
      map.setCenter(new kakao.maps.LatLng(coords.latitude, coords.longitude))
    }, () => { /* 권한 거부·시간 초과는 기본 위치로 둔다. */ }, geolocationOptions)
  }, [reportBounds])

  /**
   * 내 위치로. 누를 때마다 위치를 다시 요청하므로 브라우저가 물을 수 있는 상태면 권한을 다시 묻는다. 이미 차단된
   * 사이트는 브라우저가 묻지 않고 바로 거부하므로, 아무 반응 없이 끝나지 않게 설정에서 허용하라고 알린다.
   */
  const locate = useCallback(() => {
    setLocating(true)
    setLocateMessage('')
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      setLocating(false)
      setHere({ lat: coords.latitude, lng: coords.longitude })
      const map = mapRef.current
      if (!map) return
      moved.current = true
      if (map.getLevel() > nearbyLevel) map.setLevel(nearbyLevel)
      map.panTo(new kakao.maps.LatLng(coords.latitude, coords.longitude))
    }, error => {
      setLocating(false)
      setLocateMessage(error.code === error.PERMISSION_DENIED
        ? '위치 권한이 차단되어 있습니다. 주소창의 사이트 설정에서 위치를 허용하세요.'
        : '현재 위치를 찾지 못했습니다. 잠시 뒤 다시 시도하세요.')
    }, geolocationOptions)
  }, [])

  // 안내는 잠시 보여 준 뒤 지운다.
  useEffect(() => {
    if (!locateMessage) return
    const timer = window.setTimeout(() => setLocateMessage(''), 5000)
    return () => window.clearTimeout(timer)
  }, [locateMessage])

  const markMoved = useCallback(() => { moved.current = true }, [])
  const moveTo = useCallback((place: PlaceResult) => {
    moved.current = true
    const map = mapRef.current
    if (!map) return
    map.setLevel(place.level)
    map.setCenter(new kakao.maps.LatLng(place.lat, place.lng))
  }, [])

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
      <div className="grid h-full place-items-center p-6 text-center text-caption text-muted-foreground">
        지도를 불러오지 못했습니다. 카카오맵 JavaScript 키와, 카카오 콘솔에 현재 주소의 도메인이 등록됐는지 확인하세요.
      </div>
    )
  }
  if (loading) {
    return <div className="grid h-full place-items-center text-caption text-muted-foreground">지도를 불러오는 중…</div>
  }

  return (
    <div ref={hostRef} className="relative size-full">
      <MapSearch onPick={moveTo} />
      <Map center={initialCenter} level={7} className="size-full" onCreate={handleCreate} onIdle={reportBounds}
        onDragStart={markMoved} onZoomStart={markMoved}>
        <MarkerClusterer averageCenter minLevel={1} disableClickZoom onClusterclick={handleClusterClick}
          styles={clusterStyles} calculator={clusterCalculator}>
          {listings.map(listing => (
            <ListingMarker key={listing.listingId} listing={listing} register={register} onSelect={select} />
          ))}
        </MarkerClusterer>
        {here && (
          <CustomOverlayMap position={here} zIndex={1}>
            <div role="img" aria-label="내 위치" className="size-4 rounded-full border-2 border-white bg-primary ring-6 ring-primary/25" />
          </CustomOverlayMap>
        )}
      </Map>
      {'geolocation' in navigator && (
        <div className="absolute right-3 bottom-3 z-10 flex items-end gap-2">
          {locateMessage && (
            <p className="max-w-64 rounded-lg border bg-background/95 px-3 py-2 text-caption backdrop-blur-xl">{locateMessage}</p>
          )}
          <button type="button" onClick={locate} disabled={locating} aria-label="내 위치로"
            className="grid size-11 shrink-0 place-items-center rounded-full border bg-background/90 text-ink backdrop-blur-xl backdrop-saturate-180 transition-colors hover:bg-background disabled:opacity-70">
            {locating ? <LoaderCircle aria-hidden className="size-5 animate-spin" /> : <LocateFixed aria-hidden className="size-5 text-primary" />}
          </button>
        </div>
      )}
      <p aria-live="polite" className="sr-only">{locating ? '현재 위치를 찾는 중' : locateMessage}</p>
    </div>
  )
})
