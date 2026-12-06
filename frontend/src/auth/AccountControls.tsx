import type { MouseEventHandler } from 'react'
import { Button, buttonVariants } from '@/components/ui/button'
import type { useAccount } from './useAccount'

type AccountControlsProps = {
  session: ReturnType<typeof useAccount>
  showMemberName?: boolean
  onLogin?: MouseEventHandler<HTMLAnchorElement>
}

export function AccountControls({ session, showMemberName = true, onLogin }: AccountControlsProps) {
  const { account, error, loading, loggingOut, logout } = session

  return (
    <>
      {account?.member ? (
        <div className="flex flex-wrap items-center gap-3">
          {showMemberName && <span className="text-sm">{account.member.displayName || '로그인됨'}</span>}
          <Button variant="outline" onClick={logout} disabled={loading || loggingOut}>로그아웃</Button>
        </div>
      ) : account?.loginPath && (
        // 로그인은 백엔드 OAuth 경로로 전체 페이지를 이동한다.
        <a className={buttonVariants({ variant: 'outline' })} href={account.loginPath} onClick={onLogin}>
          Google로 로그인
        </a>
      )}
      {error && <p role="alert" className="basis-full text-sm text-destructive">{error}</p>}
    </>
  )
}
