import { Link } from 'react-router'
import { buttonVariants } from '@/components/ui/button'
import { AccountControls } from '@/auth/AccountControls'
import { useAccount } from '@/auth/useAccount'

// 임시 홈 화면. 실제 서비스 화면은 화면 설계 후 교체한다.
export function HomePage() {
  const session = useAccount()

  return (
    <main className="mx-auto max-w-3xl px-6 py-[15vh]">
      <p className="font-bold text-primary">bangpick</p>
      <h1 className="mt-2 text-4xl leading-tight font-bold sm:text-5xl">공간을 둘러보는 새로운 방법</h1>
      <p className="my-6 leading-relaxed text-muted-foreground">
        3D Gaussian Splatting 기반 가상 부동산 투어 프로젝트입니다.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Link className={buttonVariants()} to="/map">지도에서 매물 보기</Link>
        <AccountControls session={session} />
      </div>
    </main>
  )
}
