import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { ApiError } from '@/lib/api/client'
import type { Transfer } from '@/media/api'
import { openPublicTour, type PublicListing } from './api'
import { formatArea, formatPrice, roomTypeLabel } from './format'
import { TourOverlay } from './TourOverlay'
import { usePublicListing } from './usePublicListings'

type DetailProps = { listingId: string; onBack: () => void }

/**
 * 매물 상세와 3D 투어. 부모는 매물마다 key를 바꿔 렌더링하므로, 다른 매물을 고르거나 뒤로 가면
 * 진행 중인 투어 요청이 취소되고 열린 투어도 닫힌다.
 */
export function ListingDetail({ listingId, onBack }: DetailProps) {
  const queryClient = useQueryClient()
  const { data: listing, error, isPending } = usePublicListing(listingId)
  const [transfer, setTransfer] = useState<Transfer | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  useEffect(() => () => abortRef.current?.abort(), [])

  const openTour = useMutation({
    mutationFn: () => {
      abortRef.current?.abort()
      abortRef.current = new AbortController()
      return openPublicTour(listingId, abortRef.current.signal)
    },
    onSuccess: result => setTransfer(result.transfer),
    onError: failure => {
      // 공개가 끝난 매물이면 지도와 이 매물의 정보를 다시 불러온다.
      if (failure instanceof ApiError && failure.status === 404) {
        void queryClient.invalidateQueries({ queryKey: ['public-listings'] })
        void queryClient.invalidateQueries({ queryKey: ['public-listing', listingId] })
      }
    },
  })
  const { reset } = openTour
  const closeTour = useCallback(() => {
    setTransfer(null)
    // 임시 URL을 메모리에 남겨 두지 않는다.
    reset()
  }, [reset])

  const back = <Button variant="ghost" size="sm" onClick={onBack}>← 돌아가기</Button>
  if (isPending) return <div className="space-y-3">{back}<p className="text-sm text-muted-foreground">매물 정보를 불러오는 중…</p></div>
  if (error) return <div className="space-y-3">{back}<p role="alert" className="text-sm text-destructive">{error.message}</p></div>

  const facts = [roomTypeLabel(listing.roomType), formatArea(listing.areaM2)].filter(Boolean)
  return (
    <article className="space-y-4">
      {back}
      <header>
        <p className="text-sm text-muted-foreground">{listing.regionName ?? '지역 정보 없음'}</p>
        <h2 className="text-xl font-bold">{listing.title}</h2>
      </header>
      <p className="text-lg font-semibold">{formatPrice(listing.depositWon, listing.monthlyRentWon)}</p>
      {facts.length > 0 && <p className="text-sm">{facts.join(' · ')}</p>}
      {listing.description && <p className="text-sm leading-relaxed whitespace-pre-line">{listing.description}</p>}
      <Button size="lg" className="w-full" disabled={openTour.isPending} onClick={() => openTour.mutate()}>
        {openTour.isPending ? '3D 투어를 여는 중…' : '3D로 방 둘러보기'}
      </Button>
      {openTour.error && <p role="alert" className="text-sm text-destructive">{openTour.error.message}</p>}
      <p className="text-xs text-muted-foreground">
        지도 위치는 약 1km 범위의 대략적인 위치입니다. 3D 장면은 실제 치수와 다를 수 있습니다.
      </p>
      {transfer && <TourOverlay title={listing.title} transfer={transfer} onClose={closeTour} />}
    </article>
  )
}

export function ListingList({ listings, onSelect }: { listings: PublicListing[]; onSelect: (id: string) => void }) {
  return (
    <ul className="divide-y">
      {listings.map(listing => (
        <li key={listing.listingId}>
          <button type="button" className="w-full py-3 text-left hover:bg-muted/50 focus-visible:bg-muted/50"
            onClick={() => onSelect(listing.listingId)}>
            <span className="block font-medium">{listing.title}</span>
            <span className="block text-sm text-muted-foreground">
              {formatPrice(listing.depositWon, listing.monthlyRentWon)}
              {listing.regionName && ` · ${listing.regionName}`}
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}
