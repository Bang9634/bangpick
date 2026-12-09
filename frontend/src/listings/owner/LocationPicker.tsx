import { useEffect, useRef, useState } from 'react'
import { Map, MapMarker } from 'react-kakao-maps-sdk'
import { Button } from '@/components/ui/button'
import { useKakaoMapSdk } from '../kakao'

type Picked = { lat: number; lng: number; regionName?: string }
type Props = {
  appKey: string
  address: string
  position: { lat: number; lng: number } | null
  onPick: (picked: Picked) => void
}

const fallbackCenter = { lat: 37.5665, lng: 126.978 }

/**
 * 등록자가 매물의 정확한 위치를 고른다. 지도를 누르거나, 입력한 주소로 검색해 위치와 지역명을 채운다.
 * 정확한 좌표는 소유자에게만 보이고 방문자에게는 근사 위치만 공개된다(contracts/README.md "위치 공개").
 */
export default function LocationPicker({ appKey, address, position, onPick }: Props) {
  const [loading, error] = useKakaoMapSdk(appKey)
  const [message, setMessage] = useState('')
  const mapRef = useRef<kakao.maps.Map | null>(null)
  const valid = position && Number.isFinite(position.lat) && Number.isFinite(position.lng) ? position : null

  // 입력칸에서 좌표를 바꾸거나 주소를 검색하면 지도도 그 위치로 옮긴다.
  const lat = valid?.lat
  const lng = valid?.lng
  useEffect(() => {
    if (lat !== undefined && lng !== undefined && mapRef.current) mapRef.current.panTo(new kakao.maps.LatLng(lat, lng))
  }, [lat, lng])

  if (error) return <p className="text-caption text-destructive">지도를 불러오지 못했습니다. 위도·경도를 직접 입력하세요.</p>
  if (loading) return <p className="text-caption text-muted-foreground">지도를 불러오는 중…</p>

  const search = () => {
    const query = address.trim()
    if (!query) { setMessage('상세 주소를 먼저 입력하세요.'); return }
    new kakao.maps.services.Geocoder().addressSearch(query, (results, status) => {
      if (status !== kakao.maps.services.Status.OK || results.length === 0) {
        setMessage('주소로 위치를 찾지 못했습니다. 지도를 눌러 직접 고르세요.')
        return
      }
      const found = results[0]
      const region = found.address
        ? [found.address.region_1depth_name, found.address.region_2depth_name, found.address.region_3depth_name].filter(Boolean).join(' ')
        : undefined
      setMessage('주소 위치로 옮겼습니다. 필요하면 지도를 눌러 고치세요.')
      onPick({ lat: Number(found.y), lng: Number(found.x), regionName: region || undefined })
    })
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="secondary" size="sm" onClick={search}>주소로 위치 찾기</Button>
        <p aria-live="polite" className="text-caption text-muted-foreground">{message || '지도를 눌러 위치를 고를 수 있습니다.'}</p>
      </div>
      <div className="h-64 overflow-hidden rounded-sm border">
        <Map center={valid ?? fallbackCenter} level={valid ? 3 : 7} className="size-full"
          onCreate={map => { mapRef.current = map }}
          onClick={(_map, event) => onPick({ lat: event.latLng.getLat(), lng: event.latLng.getLng() })}>
          {valid && <MapMarker position={valid} />}
        </Map>
      </div>
    </div>
  )
}
