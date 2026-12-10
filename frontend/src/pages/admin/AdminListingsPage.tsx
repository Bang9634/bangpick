import { useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router'
import { RequireMember } from '@/auth/RequireMember'
import { Button } from '@/components/ui/button'
import { MAX_ADMIN_LISTINGS, MAX_HIDE_REASON, type AdminListing, type AdminListingStatus } from '@/listings/admin/api'
import { isStale, useAdminListings, useHideListing, useUnhideListing } from '@/listings/admin/hooks'
import { formatPrice, label, propertyTypeLabels } from '@/listings/format'
import { formatDateTime } from '@/listings/owner/labels'
import { ListingStatusBadge } from '@/listings/owner/status'
import { cn } from '@/lib/utils'

/** 결정 0009: 등록자가 공개한 매물을 관리자가 사후에 숨기고, 숨긴 매물은 관리자만 푼다. */
export function AdminListingsPage() {
  return <RequireMember admin><AdminListings /></RequireMember>
}

const tabs: { value: AdminListingStatus | undefined; label: string }[] = [
  { value: undefined, label: '전체' },
  { value: 'PUBLISHED', label: '공개 중' },
  { value: 'HIDDEN', label: '숨김' },
]

function AdminListings() {
  const [status, setStatus] = useState<AdminListingStatus | undefined>(undefined)
  const { data: page, error, isPending } = useAdminListings(status)
  // 다른 관리자·등록자가 먼저 바꿔 실패하면 다시 읽은 목록에서 그 행이 빠질 수 있어, 안내를 행 밖에 남긴다.
  const [notice, setNotice] = useState<string | null>(null)

  return (
    <main className="mx-auto w-full max-w-[980px] px-6 py-12 sm:py-16">
      <h1 className="text-title">매물 관리</h1>
      <p className="mt-2 max-w-2xl text-body text-muted-foreground">
        공개된 매물에 문제가 있으면 이유를 적어 숨기세요. 등록자는 이유를 보고 고칠 수 있고, 숨김은 관리자만 풀 수 있습니다.
      </p>

      <div role="group" aria-label="매물 상태" className="mt-8 inline-flex rounded-full bg-secondary p-1">
        {tabs.map(tab => (
          <button key={tab.label} type="button" aria-pressed={status === tab.value} onClick={() => { setStatus(tab.value); setNotice(null) }}
            className={cn('rounded-full px-4 py-1.5 text-caption transition-colors',
              status === tab.value ? 'bg-background font-semibold shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
            {tab.label}
          </button>
        ))}
      </div>

      {notice && (
        <div role="alert" className="mt-6 flex flex-wrap items-center gap-3 rounded-lg bg-destructive/10 px-5 py-3 text-caption text-destructive">
          <span className="flex-1">{notice} 목록을 최신 상태로 다시 불러왔습니다.</span>
          <Button variant="ghost" size="sm" onClick={() => setNotice(null)}>닫기</Button>
        </div>
      )}

      <div className="mt-6">
        {isPending ? <p className="text-caption text-muted-foreground">불러오는 중…</p>
          : error ? <p role="alert" className="text-caption text-destructive">{error.message}</p>
          : page.items.length === 0 ? (
            <p className="rounded-lg bg-secondary px-6 py-14 text-center text-body text-muted-foreground">
              {status === 'HIDDEN' ? '숨긴 매물이 없습니다.' : status === 'PUBLISHED' ? '공개된 매물이 없습니다.' : '공개 중이거나 숨긴 매물이 없습니다.'}
            </p>
          ) : (
            <>
              <ul className="divide-y rounded-lg border">
                {page.items.map(listing => <AdminListingRow key={listing.listingId} listing={listing} onStale={setNotice} />)}
              </ul>
              {page.hasMore && (
                <p className="mt-3 text-caption text-muted-foreground">
                  최근 수정한 {MAX_ADMIN_LISTINGS}개까지만 보입니다. 더 오래된 매물은 아직 이 화면에서 볼 수 없습니다.
                </p>
              )}
            </>
          )}
      </div>
    </main>
  )
}

type StaleHandler = (message: string) => void

function AdminListingRow({ listing, onStale }: { listing: AdminListing; onStale: StaleHandler }) {
  const facts = [
    listing.regionName ?? '지역 미입력',
    label(propertyTypeLabels, listing.propertyType),
    formatPrice(listing),
    `수정 ${formatDateTime(listing.updatedAt)}`,
  ].filter(Boolean)

  return (
    <li className="px-5 py-4">
      <div className="flex flex-wrap items-start gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-body font-semibold">{listing.title}</span>
            <ListingStatusBadge status={listing.status} />
          </div>
          <p className="mt-0.5 text-caption text-muted-foreground">{facts.join(' · ')}</p>
          <p className="mt-0.5 text-caption text-muted-foreground">
            등록자 <span className="font-mono" title={listing.ownerId}>{listing.ownerId.slice(0, 8)}</span>
          </p>
        </div>
        {listing.status === 'PUBLISHED' && (
          // 목록 위치를 잃지 않도록 새 탭에서 연다.
          <Link className="text-caption text-link hover:underline" to={`/listings/${encodeURIComponent(listing.listingId)}`}
            target="_blank" rel="noopener noreferrer">
            방문자 화면 보기(새 탭)
          </Link>
        )}
      </div>
      {listing.status === 'HIDDEN' && (
        <p className="mt-3 rounded-md bg-warning/10 px-4 py-3 text-caption text-warning">
          {listing.hiddenAt ? `${formatDateTime(listing.hiddenAt)}에 숨김` : '숨긴 시각 기록 없음'}
          {' · '}
          <span className="whitespace-pre-line break-words">{listing.hiddenReason ?? '사유 기록 없음(이전에 숨긴 매물)'}</span>
        </p>
      )}
      {listing.status === 'PUBLISHED' && <HideForm listingId={listing.listingId} onStale={onStale} />}
      {listing.status === 'HIDDEN' && <UnhideButton listingId={listing.listingId} onStale={onStale} />}
    </li>
  )
}

/** 사유는 등록자에게 그대로 보이므로 고칠 점을 구체적으로 적게 안내한다. */
function HideForm({ listingId, onStale }: { listingId: string; onStale: StaleHandler }) {
  const hide = useHideListing()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const fieldId = useId()
  const trimmed = reason.trim()
  const trigger = useReturnFocus(open)
  // 충돌·삭제 오류는 페이지 위에 보이므로 행에는 입력 오류만 보인다.
  const inputError = hide.error && !isStale(hide.error) ? hide.error : null

  if (!open) {
    return (
      <div className="mt-3">
        <Button ref={trigger} variant="outline" size="sm" onClick={() => setOpen(true)}>숨기기</Button>
      </div>
    )
  }
  return (
    <form className="mt-3 space-y-2" onSubmit={event => {
      event.preventDefault()
      if (trimmed) hide.mutate({ listingId, reason: trimmed }, { onError: error => { if (isStale(error)) onStale(error.message) } })
    }}>
      <label htmlFor={fieldId} className="block text-caption font-semibold">숨기는 이유</label>
      <p id={`${fieldId}-hint`} className="text-caption text-muted-foreground">
        입력한 이유는 등록자에게 그대로 보입니다. 신고자 정보나 내부 메모는 적지 말고, 고쳐야 할 점을 적으세요.
      </p>
      <textarea id={fieldId} aria-describedby={inputError ? `${fieldId}-hint ${fieldId}-error` : `${fieldId}-hint`}
        aria-invalid={inputError ? true : undefined} value={reason} maxLength={MAX_HIDE_REASON} rows={3} required autoFocus
        onChange={event => setReason(event.target.value)}
        placeholder="예: 사진과 3D 투어가 서로 다른 집입니다. 같은 집의 사진으로 바꿔 주세요."
        className="w-full rounded-md border bg-background px-3 py-2 text-body" />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="destructive" size="sm" disabled={!trimmed || hide.isPending}>
          {hide.isPending ? '숨기는 중…' : '숨기기'}
        </Button>
        <Button type="button" variant="ghost" size="sm" disabled={hide.isPending}
          onClick={() => { setOpen(false); setReason(''); hide.reset() }}>취소</Button>
        <span className="ml-auto text-caption text-muted-foreground">{reason.length}/{MAX_HIDE_REASON}</span>
      </div>
      {inputError && <p id={`${fieldId}-error`} role="alert" className="text-caption text-destructive">{inputError.message}</p>}
    </form>
  )
}

/** 숨김을 풀면 비공개(DRAFT)가 되고, 다시 공개할지는 등록자가 정한다. */
function UnhideButton({ listingId, onStale }: { listingId: string; onStale: StaleHandler }) {
  const unhide = useUnhideListing()
  const [confirming, setConfirming] = useState(false)
  const trigger = useReturnFocus(confirming)
  const otherError = unhide.error && !isStale(unhide.error) ? unhide.error : null
  return (
    <div className="mt-3">
      {confirming ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-caption">
            숨김을 풀면 비공개 상태가 되어 이 목록에서 빠지고 숨김 기록도 지워집니다. 등록자가 고친 뒤 다시 공개하면 공개 중 목록에 나타납니다.
          </span>
          <Button size="sm" autoFocus disabled={unhide.isPending}
            onClick={() => unhide.mutate(listingId, { onError: error => { if (isStale(error)) onStale(error.message) } })}>
            {unhide.isPending ? '푸는 중…' : '숨김 풀기'}
          </Button>
          <Button variant="ghost" size="sm" disabled={unhide.isPending}
            onClick={() => { setConfirming(false); unhide.reset() }}>취소</Button>
        </div>
      ) : (
        <Button ref={trigger} variant="outline" size="sm" onClick={() => setConfirming(true)}>숨김 풀기</Button>
      )}
      {otherError && <p role="alert" className="mt-2 text-caption text-destructive">{otherError.message}</p>}
    </div>
  )
}

/** 펼친 창을 닫으면 여는 버튼으로 키보드 포커스를 돌려준다. 처음 그릴 때는 옮기지 않는다. */
function useReturnFocus(expanded: boolean) {
  const trigger = useRef<HTMLButtonElement>(null)
  const wasExpanded = useRef(expanded)
  useEffect(() => {
    if (wasExpanded.current && !expanded) trigger.current?.focus()
    wasExpanded.current = expanded
  }, [expanded])
  return trigger
}
