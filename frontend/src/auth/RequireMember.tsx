import type { ReactNode } from 'react'
import { buttonVariants } from '@/components/ui/button'
import { useAccount } from './useAccount'

type Props = { children: ReactNode; admin?: boolean }

/**
 * 로그인(관리자 화면은 관리자 역할)이 필요한 화면을 감싼다. 화면 표시용 확인일 뿐이며,
 * 실제 권한은 백엔드가 세션과 역할로 다시 검사한다.
 */
export function RequireMember({ children, admin = false }: Props) {
  const { account, loading, error } = useAccount()

  if (loading && !account) return <Gate title="계정을 확인하는 중…" />
  if (!account && error) return <Gate title="계정 정보를 불러오지 못했습니다." description="잠시 후 새로고침하세요." />
  if (!account?.member) {
    if (!account?.loginPath) {
      return <Gate title="지금은 로그인을 쓸 수 없습니다." description="로그인 기능이 꺼져 있어 이 화면을 열 수 없습니다." />
    }
    return (
      <Gate title="로그인이 필요합니다." description="매물을 등록하고 관리하려면 Google 계정으로 로그인하세요.">
        <a className={buttonVariants()} href={account.loginPath}>Google로 로그인</a>
      </Gate>
    )
  }
  if (admin && account.member.role !== 'ADMIN') {
    return <Gate title="관리자만 볼 수 있는 화면입니다." />
  }
  return children
}

function Gate({ title, description, children }: { title: string; description?: string; children?: ReactNode }) {
  return (
    <main className="mx-auto max-w-[980px] px-6 py-24 text-center">
      <h1 className="text-title">{title}</h1>
      {description && <p className="mt-4 text-body text-muted-foreground">{description}</p>}
      {children && <div className="mt-8">{children}</div>}
    </main>
  )
}
