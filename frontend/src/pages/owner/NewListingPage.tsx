import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { RequireMember } from '@/auth/RequireMember'
import { Button } from '@/components/ui/button'
import { useCreateListing } from '@/listings/owner/hooks'
import { Field, inputClass } from '@/listings/owner/fields'

export function NewListingPage() {
  return <RequireMember><NewListing /></RequireMember>
}

function NewListing() {
  const navigate = useNavigate()
  const create = useCreateListing()
  const [title, setTitle] = useState('')
  const trimmed = title.trim()

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (!trimmed || create.isPending) return
    create.mutate(trimmed, {
      onSuccess: listing => navigate(`/my/listings/${encodeURIComponent(listing.listingId)}`, { replace: true }),
    })
  }

  return (
    <main className="mx-auto w-full max-w-[640px] px-6 py-12 sm:py-16">
      <Link to="/my/listings" className="text-caption text-link hover:underline">내 매물</Link>
      <h1 className="mt-2 text-title">새 매물 등록</h1>
      <p className="mt-2 text-body text-muted-foreground">
        먼저 제목을 정하세요. 가격·위치·영상은 다음 화면에서 채웁니다. 공개하기 전까지 방문자에게 보이지 않습니다.
      </p>
      <form className="mt-10 space-y-6" onSubmit={submit}>
        <Field label="제목" hint="방문자 지도와 매물 정보에 표시됩니다. 최대 100자." htmlFor="new-title">
          <input id="new-title" className={inputClass} value={title} maxLength={100} required autoFocus
            placeholder="예: 시청역 도보 5분 남향 원룸" onChange={event => setTitle(event.target.value)} />
        </Field>
        {create.error && <p role="alert" className="text-caption text-destructive">{create.error.message}</p>}
        <Button type="submit" disabled={!trimmed || create.isPending}>
          {create.isPending ? '만드는 중…' : '만들고 계속하기'}
        </Button>
      </form>
    </main>
  )
}
