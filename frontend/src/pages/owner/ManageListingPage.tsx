import { Check, ChevronLeft, Circle } from 'lucide-react'
import { Fragment, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { RequireMember } from '@/auth/RequireMember'
import { Button } from '@/components/ui/button'
import { missingPublicationFields, type OwnerListing } from '@/listings/owner/api'
import { useDeleteListing, useListingTours, useMyListing, usePublishListing, useUnpublishListing } from '@/listings/owner/hooks'
import { PhotosSection } from '@/listings/owner/PhotosSection'
import { ListingInfoForm } from '@/listings/owner/ListingInfoForm'
import { ScenesSection } from '@/listings/owner/ScenesSection'
import { formatDateTime } from '@/listings/owner/labels'
import { ListingStatusBadge } from '@/listings/owner/status'

export function ManageListingPage() {
  return <RequireMember><ManageListing /></RequireMember>
}

function ManageListing() {
  const { listingId = '' } = useParams()
  const { data: listing, error, isPending } = useMyListing(listingId)

  return (
    <main className="mx-auto w-full max-w-[980px] px-6 py-10 sm:py-14">
      <Link to="/my/listings" className="inline-flex items-center gap-1 text-caption text-link hover:underline">
        <ChevronLeft aria-hidden className="size-4" />내 매물
      </Link>
      {isPending ? <p className="mt-6 text-caption text-muted-foreground">불러오는 중…</p>
        : error ? <p role="alert" className="mt-6 text-body text-destructive">{error.message}</p>
        : (
          // 다른 매물로 옮기면 입력 중이던 내용·확인 상태가 남지 않도록 매물마다 새로 그린다.
          <Fragment key={listing.listingId}>
            <header className="mt-3 flex flex-wrap items-center gap-3">
              <h1 className="text-title">{listing.title}</h1>
              <ListingStatusBadge status={listing.status} />
            </header>
            <p className="mt-1 text-caption text-muted-foreground">마지막 수정 {formatDateTime(listing.updatedAt)}</p>

            {listing.status === 'HIDDEN' && (
              <div role="status" className="mt-6 rounded-lg bg-warning/10 px-5 py-4 text-body text-warning">
                <p>
                  관리자가 {listing.hiddenAt ? `${formatDateTime(listing.hiddenAt)}에 ` : ''}이 매물을 숨겼습니다.
                  방문자에게 보이지 않으며, 정보 수정·검수·공개를 할 수 없습니다. 3D 결과 보기와 진행 중인 처리는 계속됩니다.
                  관리자가 숨김을 풀면 비공개 상태로 돌아가 정보를 고친 뒤 다시 공개할 수 있습니다.
                </p>
                {listing.hiddenReason && (
                  <p className="mt-2"><span className="font-semibold">숨긴 이유: </span>
                    <span className="whitespace-pre-line break-words">{listing.hiddenReason}</span></p>
                )}
              </div>
            )}
            <PublishCard listing={listing} />

            <Section step={1} title="매물 정보" description="가격과 위치는 공개할 때 꼭 필요합니다.">
              {/* 입력칸은 저장 응답으로만 다시 맞춘다. 공개 상태가 바뀌어도 입력 중인 내용은 유지된다. */}
              <ListingInfoForm listing={listing} />
            </Section>
            <Section step={2} title="사진" description="방문자가 매물을 고를 때 먼저 보는 사진입니다. 첫 번째 사진이 대표 사진입니다.">
              <PhotosSection listing={listing} />
            </Section>
            <Section step={3} title="방 영상과 3D 결과" description="영상을 올리면 3D 결과가 만들어집니다. 결과를 직접 확인하고 승인한 것만 공개할 수 있습니다.">
              <ScenesSection listing={listing} />
            </Section>
            {listing.status === 'DRAFT' && <DeleteListing listingId={listing.listingId} />}
          </Fragment>
        )}
    </main>
  )
}

/** 비공개 매물만 지울 수 있다. 지우면 되돌릴 수 없으므로 한 번 더 확인한다. */
function DeleteListing({ listingId }: { listingId: string }) {
  const navigate = useNavigate()
  const remove = useDeleteListing(listingId)
  const [confirming, setConfirming] = useState(false)
  return (
    <section aria-labelledby="delete-title" className="mt-16 rounded-lg border border-destructive/30 p-6">
      <h2 id="delete-title" className="text-body font-semibold">매물 삭제</h2>
      <p className="mt-1 text-caption text-muted-foreground">
        지운 매물은 다시 볼 수 없고 사진도 함께 지워집니다. 공개 중인 매물은 공개를 내린 뒤 지울 수 있습니다.
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {confirming ? (
          <>
            <span className="text-caption">정말 지울까요?</span>
            <Button variant="destructive" size="sm" disabled={remove.isPending}
              onClick={() => remove.mutate(undefined, { onSuccess: () => navigate('/my/listings', { replace: true }) })}>
              {remove.isPending ? '지우는 중…' : '지우기'}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>취소</Button>
          </>
        ) : (
          <Button variant="destructive" size="sm" onClick={() => setConfirming(true)}>매물 삭제</Button>
        )}
      </div>
      {remove.error && <p role="alert" className="mt-2 text-caption text-destructive">{remove.error.message}</p>}
    </section>
  )
}

function Section({ step, title, description, children }: { step: number; title: string; description: string; children: ReactNode }) {
  return (
    <section aria-labelledby={`section-${step}`} className="mt-14">
      <p className="text-caption text-muted-foreground">{step}단계</p>
      <h2 id={`section-${step}`} className="text-tagline">{title}</h2>
      <p className="mt-1 mb-6 text-body text-muted-foreground">{description}</p>
      {children}
    </section>
  )
}

/** 공개 조건을 확인하고 공개·공개 내리기를 한다. 공개 버전 선택은 가장 최근에 승인한 결과를 쓴다. */
function PublishCard({ listing }: { listing: OwnerListing }) {
  const { data: tours = [] } = useListingTours(listing.listingId)
  const publish = usePublishListing(listing.listingId)
  const unpublish = useUnpublishListing(listing.listingId)
  const missing = missingPublicationFields(listing)
  const approved = tours.find(tour => tour.reviewStatus === 'APPROVED')
  const ready = missing.length === 0 && approved !== undefined
  const error = publish.error ?? unpublish.error

  if (listing.status === 'HIDDEN') return null
  return (
    <div className="mt-8 rounded-lg border p-6">
      {listing.status === 'PUBLISHED' ? (
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex-1">
            <p className="text-body font-semibold">방문자에게 공개 중입니다</p>
            <p className="mt-1 text-caption text-muted-foreground">다른 3D 결과로 바꾸려면 아래 목록에서 승인한 결과를 골라 공개하세요.</p>
          </div>
          <Link className="text-caption text-link hover:underline" to={`/listings/${encodeURIComponent(listing.listingId)}`}>방문자 화면 보기</Link>
          <Button variant="outline" disabled={unpublish.isPending} onClick={() => unpublish.mutate()}>
            {unpublish.isPending ? '내리는 중…' : '공개 내리기'}
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-end gap-6">
          <ul className="flex-1 space-y-2" aria-label="공개 조건">
            <Requirement done={missing.length === 0}>
              {missing.length === 0 ? '필수 정보를 모두 입력했습니다' : `필수 정보 입력: ${missing.join(', ')}`}
            </Requirement>
            <Requirement done={approved !== undefined}>
              {approved ? '승인한 3D 결과가 있습니다' : '3D 결과를 확인하고 승인하세요'}
            </Requirement>
          </ul>
          <Button disabled={!ready || publish.isPending} onClick={() => approved && publish.mutate(approved.tourId)}>
            {publish.isPending ? '공개하는 중…' : '지도에 공개하기'}
          </Button>
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-caption text-destructive">{error.message}</p>}
    </div>
  )
}

function Requirement({ done, children }: { done: boolean; children: string }) {
  return (
    <li className="flex items-center gap-2 text-body">
      {done ? <Check aria-hidden className="size-5 text-success" /> : <Circle aria-hidden className="size-5 text-muted-foreground" />}
      <span className={done ? '' : 'text-muted-foreground'}>{children}</span>
      <span className="sr-only">{done ? '완료' : '남음'}</span>
    </li>
  )
}
