import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, Rotate3d } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { ApiError } from '@/lib/api/client'
import type { Transfer } from '@/media/api'
import { openPublicTour, type PublicListing } from './api'
import { formatArea, formatPrice, label, propertyTypeLabels, roomStructureLabels } from './format'
import { TourOverlay } from './TourOverlay'
import { usePublicListing } from './usePublicListings'

type DetailProps = {
  listingId: string
  onBack: () => void
  backLabel?: string
  /** 지도 패널에서 열었을 때 공유용 상세 주소를 함께 보여 준다. */
  shareHref?: string
}

/**
 * 매물 상세와 3D 투어. 부모는 매물마다 key를 바꿔 렌더링하므로, 다른 매물을 고르거나 뒤로 가면
 * 진행 중인 투어 요청이 취소되고 열린 투어도 닫힌다.
 */
export function ListingDetail({ listingId, onBack, backLabel = '돌아가기', shareHref }: DetailProps) {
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

  const back = (
    <Button variant="ghost" size="sm" className="-ml-2 px-2" onClick={onBack}>
      <ChevronLeft aria-hidden />{backLabel}
    </Button>
  )
  if (isPending) return <div className="space-y-3">{back}<p className="text-caption text-muted-foreground">매물 정보를 불러오는 중…</p></div>
  if (error) return <div className="space-y-3">{back}<p role="alert" className="text-caption text-destructive">{error.message}</p></div>

  const facts = [label(propertyTypeLabels, listing.propertyType), label(roomStructureLabels, listing.roomStructure),
    formatArea(listing.areaM2)].filter(Boolean)
  return (
    <article className="space-y-5">
      {back}
      <header className="space-y-1">
        <p className="text-caption text-muted-foreground">{listing.regionName ?? '지역 정보 없음'}</p>
        <h2 className="text-lead font-semibold">{listing.title}</h2>
      </header>
      <div className="space-y-3">
        <p className="text-tagline">{formatPrice(listing)}</p>
        {facts.length > 0 && (
          <ul className="flex flex-wrap gap-2" aria-label="매물 정보">
            {facts.map(fact => (
              <li key={fact} className="rounded-full border px-3 py-1 text-caption">{fact}</li>
            ))}
          </ul>
        )}
      </div>
      {listing.description && <p className="text-body whitespace-pre-line">{listing.description}</p>}
      <div className="space-y-2">
        <Button size="lg" className="w-full" disabled={openTour.isPending} onClick={() => openTour.mutate()}>
          <Rotate3d aria-hidden className="size-5" />
          {openTour.isPending ? '3D 투어를 여는 중…' : '3D로 방 둘러보기'}
        </Button>
        {openTour.error && <p role="alert" className="text-caption text-destructive">{openTour.error.message}</p>}
      </div>
      {shareHref && <Link className="inline-block text-caption text-link hover:underline" to={shareHref}>이 매물만 따로 보기</Link>}
      <p className="text-fine text-muted-foreground">
        지도 위치는 약 1km 범위의 대략적인 위치입니다. 3D 장면은 실제 치수와 다를 수 있습니다.
      </p>
      {transfer && <TourOverlay title={listing.title} transfer={transfer} onClose={closeTour} />}
    </article>
  )
}

export function ListingList({ listings, onSelect }: { listings: PublicListing[]; onSelect: (id: string) => void }) {
  return (
    <ul className="-mx-2">
      {listings.map(listing => (
        <li key={listing.listingId}>
          <button type="button"
            className="w-full rounded-sm px-2 py-3 text-left transition-colors hover:bg-secondary focus-visible:bg-secondary"
            onClick={() => onSelect(listing.listingId)}>
            <span className="block text-body font-semibold">{listing.title}</span>
            <span className="block text-caption text-muted-foreground">
              {formatPrice(listing)}
              {listing.regionName && ` · ${listing.regionName}`}
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}
