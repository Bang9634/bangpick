import { ChevronRight, Plus } from 'lucide-react'
import { Link } from 'react-router'
import { RequireMember } from '@/auth/RequireMember'
import { buttonVariants } from '@/components/ui/button'
import { formatPrice } from '@/listings/format'
import { useMyListings } from '@/listings/owner/hooks'
import { formatDateTime } from '@/listings/owner/labels'
import { ListingStatusBadge } from '@/listings/owner/status'

export function MyListingsPage() {
  return <RequireMember><MyListings /></RequireMember>
}

function MyListings() {
  const { data: listings, error, isPending } = useMyListings()

  return (
    <main className="mx-auto w-full max-w-[980px] px-6 py-12 sm:py-16">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-title">내 매물</h1>
          <p className="mt-2 text-body text-muted-foreground">정보를 채우고 방 영상을 올린 뒤, 3D 결과를 확인해 공개하세요.</p>
        </div>
        <Link className={buttonVariants()} to="/my/listings/new"><Plus aria-hidden />새 매물 등록</Link>
      </div>

      <div className="mt-10">
        {isPending ? <p className="text-caption text-muted-foreground">불러오는 중…</p>
          : error ? <p role="alert" className="text-caption text-destructive">{error.message}</p>
          : listings.length === 0 ? (
            <div className="rounded-lg bg-secondary px-6 py-14 text-center">
              <p className="text-tagline">아직 등록한 매물이 없습니다</p>
              <p className="mt-2 text-body text-muted-foreground">제목만 정해도 시작할 수 있습니다. 나머지는 나중에 채워도 됩니다.</p>
              <Link className={`${buttonVariants({ variant: 'outline' })} mt-6`} to="/my/listings/new">첫 매물 등록하기</Link>
            </div>
          ) : (
            <ul className="divide-y rounded-lg border">
              {listings.map(listing => (
                <li key={listing.listingId}>
                  <Link to={`/my/listings/${encodeURIComponent(listing.listingId)}`}
                    className="flex items-center gap-4 px-5 py-4 transition-colors hover:bg-secondary">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-body font-semibold">{listing.title}</span>
                        <ListingStatusBadge status={listing.status} />
                      </div>
                      <p className="mt-0.5 truncate text-caption text-muted-foreground">
                        {[listing.regionName ?? '지역 미입력',
                          listing.depositWon !== null || listing.monthlyRentWon !== null
                            ? formatPrice(listing.depositWon, listing.monthlyRentWon) : '가격 미입력',
                          `수정 ${formatDateTime(listing.updatedAt)}`].join(' · ')}
                      </p>
                    </div>
                    <ChevronRight aria-hidden className="size-5 shrink-0 text-muted-foreground" />
                  </Link>
                </li>
              ))}
            </ul>
          )}
      </div>
    </main>
  )
}
