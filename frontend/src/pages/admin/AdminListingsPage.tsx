import { RequireMember } from '@/auth/RequireMember'

/**
 * 관리자 매물 관리 자리. 숨김·해제 API는 있지만 관리자용 매물 목록 API가 아직 없어 화면을 만들지 않았다.
 */
export function AdminListingsPage() {
  return (
    <RequireMember admin>
      <main className="mx-auto w-full max-w-[980px] px-6 py-14 sm:py-20">
        <p className="text-caption text-muted-foreground">준비 중인 화면</p>
        <h1 className="mt-1 text-title">매물 관리(관리자)</h1>
        <p className="mt-3 max-w-2xl text-body text-muted-foreground">
          공개된 매물을 검토하고 문제가 있으면 숨기거나 다시 보이게 하는 화면입니다.
        </p>
      </main>
    </RequireMember>
  )
}
