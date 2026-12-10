import { QuestionMark, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'
import { glass, SPRING_DURATION, SPRING_EASING } from './glass'

type Props = {
  lines: string[]
  note?: string | null
}

type Shape = { width: number, height: number, radius: string }

/**
 * 받침의 배치 크기(테두리 포함)와 둥글기. getBoundingClientRect는 누를 때의 축소(active:scale)까지 반영해
 * 목표 크기가 작게 잡히고, 애니메이션이 덜 펼쳐진 채 끝난 뒤 실제 크기로 툭 바뀐다. 그래서 변형과 무관한
 * 계산 스타일을 쓴다(border-box라 width·height에 안쪽 여백과 테두리가 포함된다). 움직이는 중에는 현재 값을 준다.
 */
function shapeOf(element: HTMLElement): Shape {
  const style = getComputedStyle(element)
  return { width: Number.parseFloat(style.width), height: Number.parseFloat(style.height), radius: style.borderRadius }
}

/** 계산된 둥글기를 그 크기에서 실제로 보이는 반지름(짧은 변의 절반 이하)으로 바꾼다. */
function cornerRadius(radius: string, size: { width: number, height: number }) {
  const value = Number.parseFloat(radius)
  const limit = Math.min(size.width, size.height) / 2
  return Number.isFinite(value) ? Math.min(value, limit) : limit
}

/**
 * 조작 안내. 처음에 펼쳐 두고, 누르면 ? 원형 버튼으로 접히며 다시 누르면 펼쳐진다(자동으로 접지 않는다).
 * 접고 펼 때 받침의 크기·모서리를 넘치지 않는 스프링 곡선으로 늘이고 줄이며, 내용은 흐림이 걷히며
 * 나타난다. 오른쪽 아래 모서리를 기준으로 커지고 작아진다. 움직임 줄이기 설정에서는 바로 바뀐다.
 */
export function GlassGuide({ lines, note = null }: Props) {
  const [open, setOpen] = useState(true)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const contentRef = useRef<HTMLSpanElement>(null)
  /** 바뀌기 직전의 받침 모양. 렌더 뒤 새 모양과 비교해 그 사이를 움직인다. */
  const from = useRef<Shape | null>(null)
  const running = useRef<Animation[]>([])

  const toggle = () => {
    const button = buttonRef.current
    if (button) {
      // 움직이는 도중에 누르면 지금 크기에서 이어서 움직인다.
      from.current = shapeOf(button)
    }
    setOpen(value => !value)
  }

  useLayoutEffect(() => {
    const button = buttonRef.current
    const content = contentRef.current
    const start = from.current
    from.current = null
    running.current.forEach(animation => animation.cancel())
    running.current = []
    if (!button || !content || !start) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const end = shapeOf(button)
    // 받침이 커지는 동안 글이 좁은 폭에 맞춰 줄바꿈되며 출렁이지 않게, 내용 폭을 최종 폭으로 고정해 둔다.
    // offsetWidth는 정수로 반올림되어 실제보다 좁으면 한 줄이 넘어가고, 고정을 풀 때 모양이 툭 바뀐다. 소수 폭을 쓴다.
    const lockedWidth = open ? getComputedStyle(content).width : ''
    content.style.width = lockedWidth
    // 둥글기는 그 크기에서 실제로 보이는 반지름으로 바꿔 움직인다. 원형(rounded-full)의 계산값은 아주 큰 수라
    // 그대로 보간하면 거의 모든 구간이 원형처럼 보이다 끝에서 갑자기 모서리가 생긴다.
    const shape = button.animate([
      { width: `${start.width}px`, height: `${start.height}px`, borderRadius: `${cornerRadius(start.radius, start)}px` },
      { width: `${end.width}px`, height: `${end.height}px`, borderRadius: `${cornerRadius(end.radius, end)}px` },
    ], { duration: SPRING_DURATION, easing: SPRING_EASING })
    const reveal = content.animate([
      { opacity: 0, filter: 'blur(6px)', transform: 'scale(0.9)' },
      { opacity: 1, filter: 'blur(0px)', transform: 'scale(1)' },
    ], { duration: 320, delay: open ? 90 : 60, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'backwards' })
    shape.finished.then(() => { content.style.width = '' }, () => { content.style.width = '' })
    running.current = [shape, reveal]
  }, [open])

  return (
    <button ref={buttonRef} type="button" aria-expanded={open} onClick={toggle}
      aria-label={open ? undefined : '조작 안내 펼치기'}
      className={cn(glass, 'relative overflow-hidden transition-[scale,background-color] duration-150 active:scale-[0.96]',
        open ? 'rounded-2xl py-2.5 pr-8 pl-3.5 text-left text-fine' : 'grid size-11 place-items-center rounded-full')}>
      <span ref={contentRef} className={cn('block origin-bottom-right', !open && 'grid place-items-center')}>
        {open ? (
          <>
            <span className="sr-only">조작 안내 접기. </span>
            <span className="block space-y-0.5">
              {lines.map(line => <span key={line} className="block">{line}</span>)}
            </span>
            {note && <span className="mt-1.5 block border-t border-ink/10 pt-1.5 text-ink/70">{note}</span>}
          </>
        ) : <QuestionMark aria-hidden className="size-5" />}
      </span>
      {open && <X aria-hidden className="absolute top-2.5 right-2.5 size-3.5 text-ink/60" />}
    </button>
  )
}
