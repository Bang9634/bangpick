import { Component, lazy, Suspense, useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { XIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { SceneFiles } from '@/media/api'

// Three.js·Spark는 무거우므로 둘러보기를 열 때만 내려받는다.
const TourViewer = lazy(() => import('@/viewer/TourViewer'))

/** 뷰어 묶음을 받지 못해도(오프라인, 배포 직후 옛 파일) 지도 화면 전체가 오류 화면으로 바뀌지 않게 한다. */
class ViewerBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    if (this.state.failed) {
      return <p role="alert" className="grid h-full place-items-center p-6 text-center text-body">
        3D 뷰어를 불러오지 못했습니다. 새로고침한 뒤 다시 시도하세요.
      </p>
    }
    return this.props.children
  }
}

type Props = { title: string; files: SceneFiles; onClose: () => void }

export function TourOverlay({ title, files, onClose }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    // 열기 전 포커스를 기억했다가 닫을 때 돌려준다. 그동안 뒤의 지도 화면은 조작할 수 없게 한다.
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const root = document.getElementById('root')
    root?.setAttribute('inert', '')
    closeRef.current?.focus()

    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose()
        return
      }
      if (event.key !== 'Tab' || !dialogRef.current) return
      const focusable = dialogRef.current.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      root?.removeAttribute('inert')
      previous?.focus()
    }
  }, [onClose])

  return createPortal(
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={`${title} 3D 투어`}
      // dark: 투어는 DESIGN.md의 어두운 면(surface-black)을 쓰고, 글자·링크 색도 어두운 면 값으로 바꾼다.
      className="dark fixed inset-0 z-50 flex flex-col bg-background text-foreground">
      <div className="flex items-center justify-between gap-3 px-4 py-2 sm:px-6">
        <h2 className="truncate text-tagline">{title}</h2>
        <Button ref={closeRef} size="icon" aria-label="닫기"
          className="bg-chip/64 text-ink hover:bg-chip/80" onClick={onClose}>
          <XIcon aria-hidden className="size-5" />
        </Button>
      </div>
      <div className="min-h-0 flex-1">
        <ViewerBoundary>
          <Suspense fallback={<p className="grid h-full place-items-center text-caption text-muted-foreground">뷰어를 준비하는 중…</p>}>
            <TourViewer key={files.ply.url} ply={files.ply} collision={files.collision} metadata={files.metadata} fill
              ariaLabel={`${title} 3D 장면`} />
          </Suspense>
        </ViewerBoundary>
      </div>
    </div>,
    document.body,
  )
}
