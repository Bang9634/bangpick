/**
 * 소개 화면 "어떻게 만드나요" 구역의 단계별 그림. 어두운 면 위에 쓰는 선 그림이며 실제 화면이 아니다.
 * animate가 false면(움직임 줄이기) 움직이는 요소 없이 한 장면만 보여 준다.
 */
const line = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round' } as const
const blue = '#2997ff'

/** 1단계: 방 평면도 안을 휴대폰 카메라가 한 바퀴 돌며 촬영한다. */
export function CaptureArt({ animate }: { animate: boolean }) {
  const path = 'M60 100 C60 50 140 40 160 70 C178 98 150 118 110 116 C80 114 60 112 60 100 Z'
  return (
    <svg viewBox="0 0 220 150" className="h-auto w-full text-white/40" aria-hidden>
      <rect x="30" y="20" width="160" height="112" rx="4" {...line} />
      <path d="M30 96 v20" {...line} stroke="#272729" strokeWidth="3" />
      <path d={path} {...line} stroke={blue} strokeOpacity="0.5" strokeDasharray="3 5" />
      {/* 움직임을 줄였을 때는 경로 위 한 지점에 멈춰 둔다. */}
      <g transform={animate ? undefined : 'translate(150 60) rotate(40)'}>
        <path d="M0 0 L26 -12 L26 12 Z" fill={blue} fillOpacity="0.18" />
        <rect x="-6" y="-4" width="12" height="8" rx="2" fill={blue} />
        {animate && <animateMotion dur="6s" repeatCount="indefinite" rotate="auto" path={path} />}
      </g>
    </svg>
  )
}

/** 2단계: 영상에서 고른 장면(프레임)들이 점 구름으로 합쳐진다. */
export function ReconstructArt({ animate }: { animate: boolean }) {
  const dots = [
    [150, 52], [162, 48], [174, 56], [186, 50], [146, 66], [158, 70], [170, 64], [182, 72], [194, 66],
    [150, 84], [164, 88], [176, 82], [188, 90], [156, 100], [170, 104], [182, 98], [194, 104], [166, 118], [180, 114],
  ]
  return (
    <svg viewBox="0 0 220 150" className="h-auto w-full text-white/40" aria-hidden>
      {[0, 1, 2].map(index => (
        <rect key={index} x={22 + index * 10} y={40 + index * 10} width="56" height="40" rx="3" {...line}
          fill="#272729" className={animate ? 'home-frame' : undefined} style={{ animationDelay: `${index * 0.4}s` }} />
      ))}
      <path d="M104 80 h22 m-6 -5 l6 5 l-6 5" {...line} />
      {dots.map(([x, y], index) => (
        <circle key={index} cx={x} cy={y} r="3.2" fill={blue}
          className={animate ? 'home-dot' : undefined}
          style={animate ? { animationDelay: `${(index % 7) * 0.18}s` } : { opacity: 0.85 }} />
      ))}
    </svg>
  )
}

/** 3단계: 지도에서 매물 핀을 누르면 방이 열린다. */
export function ExploreArt({ animate }: { animate: boolean }) {
  return (
    <svg viewBox="0 0 220 150" className="h-auto w-full text-white/40" aria-hidden>
      <path d="M20 120 L70 100 L130 116 L200 92" {...line} />
      <path d="M20 70 L80 60 L120 76 L200 54" {...line} strokeOpacity="0.5" />
      <ellipse cx="110" cy="112" rx="18" ry="5" fill={blue} fillOpacity="0.25"
        className={animate ? 'home-ripple' : undefined} />
      <g className={animate ? 'home-pin' : undefined}>
        <path d="M110 108 C98 92 94 84 94 76 a16 16 0 0 1 32 0 c0 8 -4 16 -16 32 Z" fill={blue} />
        <path d="M103 78 l7 -6 l7 6 v8 h-14 Z" fill="#fff" />
      </g>
    </svg>
  )
}
