import { Link, useParams } from 'react-router'
import { RequireMember } from '@/auth/RequireMember'
import { buttonVariants } from '@/components/ui/button'

type PlannedProps = { title: string; description: string; steps?: string[]; action?: { to: string; label: string } }

/**
 * 화면 구조만 먼저 잡아 둔 등록자·관리자 화면. 백엔드 API(contracts/README.md "매물과 투어 공개")는 있으며,
 * 실제 화면은 각 작업에서 이 자리를 채운다.
 */
function PlannedPage({ title, description, steps, action }: PlannedProps) {
  return (
    <main className="mx-auto w-full max-w-[980px] px-6 py-14 sm:py-20">
      <p className="text-caption text-muted-foreground">준비 중인 화면</p>
      <h1 className="mt-1 text-title">{title}</h1>
      <p className="mt-3 max-w-2xl text-body text-muted-foreground">{description}</p>
      {steps && (
        <ol className="mt-10 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {steps.map((step, index) => (
            <li key={step} className="rounded-lg border p-5">
              <p className="text-caption text-muted-foreground">{index + 1}</p>
              <p className="mt-1 text-body font-semibold">{step}</p>
            </li>
          ))}
        </ol>
      )}
      {action && <Link className={`${buttonVariants({ variant: 'outline' })} mt-10`} to={action.to}>{action.label}</Link>}
    </main>
  )
}

const ownerSteps = ['매물 정보 입력', '방 영상 올리기', '3D 결과 확인·승인', '지도에 공개']

export function MyListingsPage() {
  return (
    <RequireMember>
      <PlannedPage title="내 매물" description="등록한 매물과 3D 처리 상태를 한곳에서 확인하는 화면입니다."
        steps={ownerSteps} action={{ to: '/my/listings/new', label: '새 매물 등록' }} />
    </RequireMember>
  )
}

export function NewListingPage() {
  return (
    <RequireMember>
      <PlannedPage title="매물 등록" description="매물 정보를 입력하고 방 영상을 올리면 3D 장면을 만들기 시작합니다."
        action={{ to: '/my/listings', label: '내 매물로' }} />
    </RequireMember>
  )
}

export function ManageListingPage() {
  const { listingId = '' } = useParams()
  return (
    <RequireMember>
      <PlannedPage title="매물 관리"
        description={`매물(${listingId})의 영상 처리 상태를 보고, 3D 결과를 승인한 뒤 공개하거나 공개를 내리는 화면입니다.`}
        steps={ownerSteps} action={{ to: '/my/listings', label: '내 매물로' }} />
    </RequireMember>
  )
}

export function AdminListingsPage() {
  return (
    <RequireMember admin>
      <PlannedPage title="매물 관리(관리자)" description="공개된 매물을 검토하고 문제가 있으면 숨기거나 다시 보이게 하는 화면입니다." />
    </RequireMember>
  )
}
