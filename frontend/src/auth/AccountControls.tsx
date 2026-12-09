import type { MouseEventHandler } from 'react'
import { Button, buttonVariants } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { useAccount } from './useAccount'

type AccountControlsProps = {
  session: ReturnType<typeof useAccount>
  showMemberName?: boolean
  onLogin?: MouseEventHandler<HTMLAnchorElement>
  /** nav는 상단 검은 내비게이션용 작은 글자 조작이다. 이때 오류는 부모가 따로 표시한다. */
  tone?: 'default' | 'nav'
}

const navAction = 'rounded-xs px-1 py-1 text-nav text-white/80 transition-colors hover:text-white disabled:opacity-40'

export function AccountControls({ session, showMemberName = true, onLogin, tone = 'default' }: AccountControlsProps) {
  const { account, error, loading, loggingOut, logout } = session
  const nav = tone === 'nav'

  return (
    <>
      {account?.member ? (
        <div className={cn('flex flex-wrap items-center', nav ? 'gap-4' : 'gap-3')}>
          {showMemberName && (
            <span className={nav ? 'max-w-40 truncate text-nav text-white/80' : 'text-caption'}>
              {account.member.displayName || '로그인됨'}
            </span>
          )}
          {nav ? (
            <button type="button" className={navAction} onClick={logout} disabled={loading || loggingOut}>로그아웃</button>
          ) : (
            <Button variant="outline" onClick={logout} disabled={loading || loggingOut}>로그아웃</Button>
          )}
        </div>
      ) : account?.loginPath && (
        // 로그인은 백엔드 OAuth 경로로 전체 페이지를 이동한다.
        <a className={nav ? navAction : buttonVariants({ variant: 'outline' })} href={account.loginPath} onClick={onLogin}>
          {nav ? '로그인' : 'Google로 로그인'}
        </a>
      )}
      {!nav && error && <p role="alert" className="basis-full text-caption text-destructive">{error}</p>}
    </>
  )
}
