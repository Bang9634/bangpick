import { Link, NavLink, Outlet } from 'react-router'
import { AccountControls } from '@/auth/AccountControls'
import { useAccount } from '@/auth/useAccount'
import { cn } from '@/lib/utils'

const navLink = ({ isActive }: { isActive: boolean }) => cn(
  'rounded-xs px-1 py-1 text-nav transition-colors hover:text-white',
  isActive ? 'text-white' : 'text-white/80',
)

/**
 * 모든 화면의 공통 틀. DESIGN.md의 global-nav처럼 얇은 검은 띠에 서비스 이름·주요 화면·로그인을 둔다.
 * 높이는 index.css의 --spacing-nav이며, 화면을 꽉 채우는 지도는 이 높이를 빼고 계산한다.
 */
export function RootLayout() {
  const session = useAccount()
  const member = session.account?.member

  return (
    <div className="flex min-h-svh flex-col">
      <header className="sticky top-0 z-40 bg-black text-white">
        <nav aria-label="주요 메뉴" className="mx-auto flex h-nav max-w-[1440px] items-center gap-6 px-4 sm:px-6">
          <Link to="/" className="rounded-xs text-caption font-semibold tracking-tight">bangpick</Link>
          <NavLink to="/map" className={navLink}>지도</NavLink>
          {member && <NavLink to="/my/listings" className={navLink}>내 매물</NavLink>}
          {member?.role === 'ADMIN' && <NavLink to="/admin/listings" className={navLink}>관리</NavLink>}
          <div className="ml-auto flex items-center">
            <AccountControls session={session} tone="nav" />
          </div>
        </nav>
      </header>
      {session.error && (
        <p role="alert" className="bg-secondary px-4 py-2 text-center text-caption text-destructive">{session.error}</p>
      )}
      <div className="flex flex-1 flex-col">
        <Outlet />
      </div>
    </div>
  )
}
