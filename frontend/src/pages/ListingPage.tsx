import { useNavigate, useParams } from 'react-router'
import { ListingDetail } from '@/listings/ListingPanel'

/** 공유 링크로 여는 매물 상세. 지도 패널과 같은 상세를 쓰고, 돌아가기는 지도에서 이 매물을 선택한 상태로 연다. */
export function ListingPage() {
  const { listingId = '' } = useParams()
  const navigate = useNavigate()

  return (
    <main className="mx-auto w-full max-w-[640px] px-6 py-10 sm:py-14">
      <ListingDetail key={listingId} listingId={listingId}
        onBack={() => navigate(`/map?listing=${encodeURIComponent(listingId)}`)} backLabel="지도에서 보기" />
    </main>
  )
}
