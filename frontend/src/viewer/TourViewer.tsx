import { Box, QuestionMark, RotateCcw, X } from 'lucide-react'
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

/**
 * 화면 위 조작 요소의 유리 받침. 장면이 흰 벽이든 어두운 곳이든 읽히도록 밝은 반투명 면에 뒤 장면을 흐리게
 * 비추고 어두운 글씨를 쓴다. 테두리 위쪽의 밝은 선은 유리 가장자리 반사다(그림자는 쓰지 않는다, DESIGN.md).
 */
const glass = 'border border-white/50 bg-white/55 text-ink backdrop-blur-xl backdrop-saturate-150 '
  + 'shadow-[inset_0_1px_0_rgb(255_255_255/0.7),inset_0_0_0_0.5px_rgb(0_0_0/0.08)] hover:bg-white/70'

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
  /** 조작 안내는 처음에 펼쳐 두고, 누르면 ? 버튼으로 접힌다. 자동으로 접지 않는다. */
  const [guideOpen, setGuideOpen] = useState(true)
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
  const guide = touch
    ? ['조이패드로 이동', '화면을 끌어 둘러보기', '두 손가락으로 확대']
    : [...(fill ? [] : ['화면을 누른 뒤 키로 조작']), 'W A S D·방향키로 이동(Shift는 빠르게)', 'Q E로 아래·위 이동', '끌어서 둘러보기 · 휠로 확대']
  const collisionNote = collisionState === 'failed' ? '이동 제한 데이터를 불러오지 못해 자유롭게 이동합니다.'
    : collisionState === 'none' ? '이동 제한 데이터가 없어 벽을 통과할 수 있습니다.' : null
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
          <div className="absolute top-[max(0.75rem,env(safe-area-inset-top))] left-[max(0.75rem,env(safe-area-inset-left))] flex flex-wrap gap-2 pr-3">
            <button type="button" onClick={() => engineRef.current?.reset()}
              className={cn('inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-caption', glass)}>
              <RotateCcw aria-hidden className="size-4" />시점 초기화
            </button>
            {collisionState === 'loaded' && (
              <button type="button" aria-pressed={showCollision} onClick={toggleCollision}
                className={cn('inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-caption',
                  showCollision ? 'bg-primary text-white' : glass)}>
                <Box aria-hidden className="size-4" />이동 제한 영역
              </button>
            )}
          </div>
          {/* 터치 기기는 왼쪽 아래 조이패드(왼쪽 여백 + 지름 8rem)와 겹치지 않도록 안내 폭을 그만큼 줄인다. */}
          <div className={cn('absolute right-[max(0.75rem,env(safe-area-inset-right))] bottom-[max(0.75rem,env(safe-area-inset-bottom))] flex justify-end',
            touch ? 'max-w-[calc(100%-11rem)]' : 'max-w-[min(70%,24rem)]')}>
            {/* 같은 버튼이 펼친 안내와 접힌 ? 버튼을 오가므로 눌러도 포커스가 유지된다. */}
            <button type="button" aria-expanded={guideOpen} onClick={() => setGuideOpen(open => !open)}
              aria-label={guideOpen ? undefined : '조작 안내 펼치기'}
              className={cn(glass, guideOpen
                ? 'relative rounded-2xl py-2.5 pr-8 pl-3.5 text-left text-fine'
                : 'grid size-11 place-items-center rounded-full')}>
              {guideOpen ? (
                <>
                  <span className="sr-only">조작 안내 접기. </span>
                  <ul className="space-y-0.5">
                    {guide.map(line => <li key={line}>{line}</li>)}
                  </ul>
                  {collisionNote && <p className="mt-1.5 border-t border-ink/10 pt-1.5 text-ink/70">{collisionNote}</p>}
                  <X aria-hidden className="absolute top-2.5 right-2.5 size-3.5 text-ink/60" />
                </>
              ) : <QuestionMark aria-hidden className="size-5" />}
            </button>
          </div>
          {touch && (
            <div className="absolute bottom-[max(1.5rem,env(safe-area-inset-bottom))] left-[max(1.5rem,env(safe-area-inset-left))]">
              <Joystick onMove={(x, y) => engineRef.current?.setStick(x, y)} />
            </div>
          )}
        </>
      )}
    </div>
  )
}
