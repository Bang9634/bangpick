import { useEffect, useRef, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'

/**
 * 끌어서 돌려 보는 예시 방. 3D 투어에서 방을 여러 방향으로 둘러본다는 느낌만 전하는 CSS 3D 그림이며,
 * 실제 3D 뷰어(Three.js·Spark)와는 관계없다. 뒤쪽 벽 두 면과 바닥만 있는 모형이라 회전 범위를 제한한다.
 */
const minAngle = -5
const maxAngle = 75
const W = 280
const D = 210
const H = 150

const face = (width: number, height: number, transform: string): CSSProperties => ({
  position: 'absolute', left: '50%', top: '50%', width, height,
  marginLeft: -width / 2, marginTop: -height / 2, transform, transformStyle: 'preserve-3d',
})

const clamp = (angle: number) => Math.min(maxAngle, Math.max(minAngle, angle))

export function RoomTurntable({ animate }: { animate: boolean }) {
  const roomRef = useRef<HTMLDivElement>(null)
  const sliderRef = useRef<HTMLDivElement>(null)
  const angle = useRef(35)
  const touched = useRef(false)
  const drag = useRef<{ x: number; start: number } | null>(null)

  const apply = (next: number) => {
    angle.current = clamp(next)
    if (roomRef.current) roomRef.current.style.transform = `rotateX(-22deg) rotateY(${-angle.current}deg)`
    sliderRef.current?.setAttribute('aria-valuenow', String(Math.round(angle.current)))
  }

  useEffect(() => {
    apply(angle.current)
    if (!animate) return
    // 사용자가 직접 돌리기 전까지 천천히 좌우로 흔든다.
    let frame = 0
    const started = performance.now()
    const tick = (now: number) => {
      if (touched.current) return
      apply(35 + Math.sin((now - started) / 2200) * 25)
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [animate])

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    touched.current = true
    drag.current = { x: event.clientX, start: angle.current }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current) apply(drag.current.start + (event.clientX - drag.current.x) * 0.4)
  }
  const onPointerUp = () => { drag.current = null }
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === 'ArrowLeft' ? -10 : event.key === 'ArrowRight' ? 10 : 0
    if (!step) return
    event.preventDefault()
    touched.current = true
    apply(angle.current + step)
  }

  return (
    <div ref={sliderRef} role="slider" tabIndex={0} aria-label="예시 방 돌려 보기"
      aria-valuemin={minAngle} aria-valuemax={maxAngle} aria-valuenow={35}
      className="relative h-[320px] cursor-grab touch-pan-y rounded-lg select-none active:cursor-grabbing sm:h-[380px]"
      style={{ perspective: 1000 }}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}>
      {/* 좁은 화면에서는 모형 전체를 줄여 가로로 넘치지 않게 한다. */}
      <div className="absolute inset-0 scale-75 sm:scale-100" style={{ transformStyle: 'preserve-3d' }}>
      <div ref={roomRef} className="absolute inset-0" style={{ transformStyle: 'preserve-3d' }}>
        {/* 바닥 */}
        <div className="home-room-floor rounded-xs" style={face(W, D, `translateY(${H / 2}px) rotateX(90deg)`)}>
          <div className="absolute rounded-xs bg-white shadow-[0_0_0_1px_#d2d2d7]"
            style={{ left: W - 120, top: 14, width: 100, height: 120, transform: 'translateZ(22px)' }} />
          <div className="absolute rounded-full bg-[#0066cc]/10" style={{ left: 30, top: D - 90, width: 110, height: 60 }} />
        </div>
        {/* 뒤쪽 벽과 창문 */}
        <div className="home-room-wall" style={face(W, H, `translateZ(${-D / 2}px)`)}>
          <div className="absolute rounded-xs border-2 border-[#0066cc]/60 bg-[#0066cc]/8" style={{ left: 90, top: 34, width: 100, height: 56 }} />
        </div>
        {/* 왼쪽 벽과 문 */}
        <div className="home-room-wall" style={face(D, H, `translateX(${-W / 2}px) rotateY(90deg)`)}>
          <div className="absolute rounded-t-xs border-2 border-b-0 border-[#0066cc]/60" style={{ left: 120, bottom: 0, width: 50, height: 112 }} />
        </div>
      </div>
      </div>
    </div>
  )
}
