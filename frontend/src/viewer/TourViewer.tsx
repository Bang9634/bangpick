import { Box, RotateCcw } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { cn } from '@/lib/utils'
import type { Transfer } from '@/media/api'
import { ViewerEngine, type CollisionState } from './engine'
import { Joystick } from './Joystick'

type Props = {
  ply: Transfer
  /** 충돌 데이터 GLB. 없으면 벽을 통과해 자유롭게 움직인다. */
  collision?: Transfer | null
  /** 부모 높이를 모두 채운다(전체 화면 투어). 아니면 미리보기 높이를 쓴다. */
  fill?: boolean
  ariaLabel?: string
}

const coarse = '(pointer: coarse)'
const subscribe = (change: () => void) => {
  const list = window.matchMedia(coarse)
  list.addEventListener('change', change)
  return () => list.removeEventListener('change', change)
}
/** 손가락으로 조작하는 기기인지. 키보드 대신 조이패드를 보여 준다. */
function useTouchDevice() {
  return useSyncExternalStore(subscribe, () => window.matchMedia(coarse).matches, () => false)
}

/**
 * 3D 투어 뷰어(PLY + 충돌 GLB). 1인칭 시점이다. 데스크톱은 WASD·방향키 수평 이동, Q·E 높이 조절, 마우스 끌기
 * 둘러보기, 휠 확대(시야각)이고, 모바일은 가상 조이패드 이동, 한 손가락 끌기 둘러보기, 두 손가락 확대다.
 * 시점 초기화로 처음 위치·시선·시야각으로 돌아간다.
 */
export default function TourViewer({ ply, collision = null, fill = false, ariaLabel = '3D 장면' }: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLDivElement>(null)
  const engineRef = useRef<ViewerEngine | null>(null)
  const [status, setStatus] = useState('3D 장면을 내려받고 있습니다…')
  const [collisionState, setCollisionState] = useState<CollisionState>('none')
  const [showCollision, setShowCollision] = useState(false)
  const touch = useTouchDevice()

  useEffect(() => {
    const host = hostRef.current
    const frame = frameRef.current
    if (!host || !frame) return
    // 파일이 바뀌면 부모가 key로 다시 마운트한다. 여기서는 한 번 열고 닫는 것만 다룬다.
    const abort = new AbortController()
    let engine: ViewerEngine | null = null
    Promise.resolve()
      .then(() => {
        // StrictMode처럼 열자마자 닫히면 엔진을 만들지 않는다.
        if (abort.signal.aborted) return 'none' as CollisionState
        try {
          // 전체 화면 투어는 화면 어디서든, 페이지 안 미리보기는 뷰어에 포커스가 있을 때만 이동 키를 받는다.
          engine = new ViewerEngine(host, fill ? window : frame)
        } catch {
          throw new Error('WebGL2를 사용할 수 없습니다. 브라우저의 하드웨어 가속을 확인하세요.')
        }
        engineRef.current = engine
        return engine.load(ply, collision, abort.signal)
      })
      .then(state => { if (!abort.signal.aborted) { setCollisionState(state); setStatus('') } })
      .catch(error => {
        if (abort.signal.aborted) return
        // 실패하면 WebGL과 키 입력을 바로 놓아 준다.
        engine?.dispose()
        engineRef.current = null
        setStatus(error instanceof Error ? error.message : '3D 장면을 불러오지 못했습니다.')
      })
    return () => {
      abort.abort()
      engineRef.current = null
      engine?.dispose()
    }
  }, [ply, collision, fill])

  const ready = status === ''
  const toggleCollision = () => {
    const next = !showCollision
    setShowCollision(next)
    engineRef.current?.setCollisionVisible(next)
  }

  return (
    <div ref={frameRef} tabIndex={fill ? undefined : 0} aria-label={fill ? undefined : `${ariaLabel}. 누른 뒤 W A S D로 이동합니다.`}
      className={cn('relative overflow-hidden bg-black text-white outline-offset-2', fill ? 'h-full' : 'h-[clamp(250px,56vh,560px)] rounded-sm')}>
      <div ref={hostRef} className="size-full [&_canvas]:block [&_canvas]:touch-none [&_canvas]:cursor-grab [&_canvas]:active:cursor-grabbing" role="img" aria-label={ariaLabel} />
      {status && <p role="status" className="absolute inset-0 grid place-items-center p-6 text-center text-caption">{status}</p>}
      {ready && (
        <>
          <div className="absolute top-3 left-3 flex flex-wrap gap-2">
            <button type="button" onClick={() => engineRef.current?.reset()}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-chip/64 px-3 text-caption text-ink backdrop-blur hover:bg-chip/80">
              <RotateCcw aria-hidden className="size-4" />시점 초기화
            </button>
            {collisionState === 'loaded' && (
              <button type="button" aria-pressed={showCollision} onClick={toggleCollision}
                className={cn('inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-caption backdrop-blur',
                  showCollision ? 'bg-primary text-white' : 'bg-chip/64 text-ink hover:bg-chip/80')}>
                <Box aria-hidden className="size-4" />이동 제한 영역
              </button>
            )}
          </div>
          <p className="pointer-events-none absolute right-3 bottom-3 max-w-[60%] text-right text-fine text-white/70">
            {touch ? '조이패드로 이동 · 화면을 끌어 둘러보기 · 두 손가락으로 확대'
              : `${fill ? '' : '화면을 누른 뒤 '}W A S D·방향키로 이동(Shift는 빠르게) · Q E로 아래·위 · 끌어서 둘러보기 · 휠로 확대`}
            {collisionState === 'failed' && <><br />이동 제한 데이터를 불러오지 못해 자유롭게 이동합니다.</>}
            {collisionState === 'none' && <><br />이동 제한 데이터가 없어 벽을 통과할 수 있습니다.</>}
          </p>
          {touch && (
            <div className="absolute bottom-6 left-6">
              <Joystick onMove={(x, y) => engineRef.current?.setStick(x, y)} />
            </div>
          )}
        </>
      )}
    </div>
  )
}
