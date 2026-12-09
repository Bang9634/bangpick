import { Link } from 'react-router'
import { buttonVariants } from '@/components/ui/button'

type MessageProps = { title: string; description: string }

function PageMessage({ title, description }: MessageProps) {
  return (
    <main className="mx-auto max-w-[980px] px-6 py-24 text-center">
      <h1 className="text-title">{title}</h1>
      <p className="mt-4 mb-8 text-body text-muted-foreground">{description}</p>
      <Link className={buttonVariants({ variant: 'outline' })} to="/">홈으로</Link>
    </main>
  )
}

export function NotFoundPage() {
  return <PageMessage title="페이지를 찾을 수 없습니다." description="주소를 확인하세요." />
}

/** 라우트 렌더링·지연 로딩 중 오류가 나면 표시한다. */
export function RouteErrorPage() {
  return <PageMessage title="화면을 표시하지 못했습니다." description="잠시 후 다시 시도하세요." />
}
