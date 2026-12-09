import type { CSSProperties } from 'react'
import { seededRandom } from './motion'

/**
 * 흩어진 점이 모여 방의 윤곽이 되는 그림. 3D Gaussian Splatting이 작은 반투명 점(가우시안)을 쌓아
 * 장면을 표현한다는 점을 단순하게 보여 준다. 실제 재구성 결과가 아닌 설명용 그림이다.
 */
type Vec3 = [number, number, number]
type Tone = 'wall' | 'accent' | 'floor'
type Splat = { x: number; y: number; r: number; tone: Tone; dx: number; dy: number; delay: number; opacity: number }

const scale = 52
const origin = { x: 240, y: 150 }
const cos30 = Math.cos(Math.PI / 6)

/** 등각 투영. x는 오른쪽 아래, y는 왼쪽 아래, z는 위쪽이다. */
function project([x, y, z]: Vec3) {
  return { x: origin.x + (x - y) * cos30 * scale, y: origin.y + (x + y) * 0.5 * scale - z * scale }
}

const W = 4
const D = 3.2
const H = 2.4

function rect(a: Vec3, b: Vec3, c: Vec3, d: Vec3): [Vec3, Vec3][] {
  return [[a, b], [b, c], [c, d], [d, a]]
}

/** 방의 선: 바닥, 뒤쪽 두 벽, 창문, 문, 침대. */
const edges: { from: Vec3; to: Vec3; tone: Tone }[] = [
  ...rect([0, 0, 0], [W, 0, 0], [W, D, 0], [0, D, 0]).map(([from, to]) => ({ from, to, tone: 'wall' as Tone })),
  { from: [0, 0, 0], to: [0, 0, H], tone: 'wall' },
  { from: [W, 0, 0], to: [W, 0, H], tone: 'wall' },
  { from: [0, D, 0], to: [0, D, H], tone: 'wall' },
  { from: [0, 0, H], to: [W, 0, H], tone: 'wall' },
  { from: [0, 0, H], to: [0, D, H], tone: 'wall' },
  ...rect([1.3, 0, 1.0], [2.9, 0, 1.0], [2.9, 0, 1.9], [1.3, 0, 1.9]).map(([from, to]) => ({ from, to, tone: 'accent' as Tone })),
  ...rect([0, 2.0, 0], [0, 2.8, 0], [0, 2.8, 1.9], [0, 2.0, 1.9]).map(([from, to]) => ({ from, to, tone: 'accent' as Tone })),
  ...rect([2.4, 0.2, 0.45], [3.8, 0.2, 0.45], [3.8, 2.0, 0.45], [2.4, 2.0, 0.45]).map(([from, to]) => ({ from, to, tone: 'wall' as Tone })),
  { from: [2.4, 2.0, 0], to: [2.4, 2.0, 0.45], tone: 'wall' },
  { from: [3.8, 2.0, 0], to: [3.8, 2.0, 0.45], tone: 'wall' },
  { from: [3.8, 0.2, 0], to: [3.8, 0.2, 0.45], tone: 'wall' },
]

function buildSplats(): Splat[] {
  const random = seededRandom(7)
  const splats: Splat[] = []
  const add = (point: Vec3, tone: Tone, size: number) => {
    const { x, y } = project(point)
    const angle = random() * Math.PI * 2
    const distance = 40 + random() * 120
    splats.push({
      x, y, tone,
      r: size * (0.7 + random() * 0.6),
      dx: Math.cos(angle) * distance,
      dy: Math.sin(angle) * distance,
      // 바닥부터 차례로 모이도록 높이와 순서에 따라 늦춘다.
      delay: point[2] * 0.25 + random() * 0.9,
      opacity: 0.55 + random() * 0.45,
    })
  }
  for (const { from, to, tone } of edges) {
    const length = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2])
    const count = Math.max(2, Math.round(length / 0.17))
    for (let i = 0; i <= count; i++) {
      const t = i / count
      const jitter = () => (random() - 0.5) * 0.06
      add([from[0] + (to[0] - from[0]) * t + jitter(), from[1] + (to[1] - from[1]) * t + jitter(),
        from[2] + (to[2] - from[2]) * t + jitter()], tone, tone === 'accent' ? 3.4 : 3)
    }
  }
  // 바닥과 벽면에 드문드문 흐린 점을 뿌려 면이 있다는 느낌을 준다.
  for (let i = 0; i < 70; i++) add([random() * W, random() * D, 0], 'floor', 4.5)
  for (let i = 0; i < 40; i++) add([random() * W, 0, random() * H], 'floor', 4.5)
  for (let i = 0; i < 30; i++) add([0, random() * D, random() * H], 'floor', 4.5)
  return splats
}

const splats = buildSplats()
const fills: Record<Tone, string> = { wall: 'url(#splat-ink)', accent: 'url(#splat-blue)', floor: 'url(#splat-mist)' }

export function SplatRoom({ animate }: { animate: boolean }) {
  return (
    <svg viewBox="0 0 480 360" className="h-auto w-full" role="img"
      aria-label="작은 점들이 모여 창문과 문, 침대가 있는 방의 윤곽을 이루는 그림">
      <defs>
        <radialGradient id="splat-ink">
          <stop offset="0" stopColor="#1d1d1f" stopOpacity="0.85" />
          <stop offset="1" stopColor="#1d1d1f" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="splat-blue">
          <stop offset="0" stopColor="#0066cc" stopOpacity="0.95" />
          <stop offset="1" stopColor="#0066cc" stopOpacity="0" />
        </radialGradient>
        <radialGradient id="splat-mist">
          <stop offset="0" stopColor="#86868b" stopOpacity="0.35" />
          <stop offset="1" stopColor="#86868b" stopOpacity="0" />
        </radialGradient>
      </defs>
      {splats.map((splat, index) => (
        <circle key={index} cx={splat.x} cy={splat.y} r={splat.r} fill={fills[splat.tone]} opacity={splat.opacity}
          className={animate ? 'home-splat' : undefined}
          style={animate ? {
            '--dx': `${splat.dx}px`, '--dy': `${splat.dy}px`, animationDelay: `${splat.delay}s`,
          } as CSSProperties : undefined} />
      ))}
    </svg>
  )
}
