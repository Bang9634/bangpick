import { useEffect, useRef, useState, type PointerEvent } from 'react'

const RADIUS = 48

/**
 * 모바일용 가상 조이패드. 받침 안에서 손잡이를 끌면 방향과 세기(-1~1)를 알린다. 손을 떼면 멈춘다.
 * 조이패드 위의 터치는 화면 회전(오르빗)으로 넘어가지 않는다.
 */
export function Joystick({ onMove }: { onMove: (x: number, y: number) => void }) {
  const baseRef = useRef<HTMLDivElement>(null)
  const [knob, setKnob] = useState({ x: 0, y: 0 })
  const active = useRef<number | null>(null)
  // 조이패드가 사라질 때(기기 전환·닫기) 이동이 남지 않도록 멈춘다.
  const onMoveRef = useRef(onMove)
  useEffect(() => { onMoveRef.current = onMove })
  useEffect(() => () => onMoveRef.current(0, 0), [])

  const update = (event: PointerEvent<HTMLDivElement>) => {
    const base = baseRef.current
    if (!base) return
    const rect = base.getBoundingClientRect()
    let x = event.clientX - (rect.left + rect.width / 2)
    let y = event.clientY - (rect.top + rect.height / 2)
    const length = Math.hypot(x, y)
    if (length > RADIUS) { x = (x / length) * RADIUS; y = (y / length) * RADIUS }
    setKnob({ x, y })
    // 화면 좌표는 아래가 +y이므로 앞쪽(+)으로 뒤집는다.
    onMove(x / RADIUS, -y / RADIUS)
  }
  /** 조이패드를 잡은 손가락의 입력만 끝낸다. 다른 손가락이 떨어져도 이동은 이어진다. */
  const release = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerId !== active.current) return
    active.current = null
    setKnob({ x: 0, y: 0 })
    onMove(0, 0)
  }

  return (
    <div ref={baseRef} role="application" aria-label="이동 조이패드. 끄는 방향으로 이동합니다."
      className="relative size-32 touch-none rounded-full border border-white/25 bg-white/10 backdrop-blur-md select-none"
      onPointerDown={event => {
        // 이미 한 손가락이 잡고 있으면 다른 손가락은 무시한다.
        if (active.current !== null) return
        active.current = event.pointerId
        // 손가락이 받침 밖으로 나가도 이동을 이어 가도록 포인터를 붙잡는다(지원하지 않으면 무시).
        try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* 붙잡지 못해도 동작한다 */ }
        update(event)
      }}
      onPointerMove={event => { if (active.current === event.pointerId) update(event) }}
      onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release}>
      <div className="pointer-events-none absolute top-1/2 left-1/2 size-14 rounded-full bg-white/70 shadow-[0_0_0_1px_rgb(0_0_0/10%)]"
        style={{ transform: `translate(calc(-50% + ${knob.x}px), calc(-50% + ${knob.y}px))` }} />
    </div>
  )
}
