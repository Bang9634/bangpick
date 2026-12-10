/**
 * 화면 위 조작 요소의 유리 받침. 장면이 흰 벽이든 어두운 곳이든 읽히도록 밝은 반투명 면에 뒤 장면을 흐리게
 * 비추고 어두운 글씨를 쓴다. 테두리 위쪽의 밝은 선은 유리 가장자리 반사다(그림자는 쓰지 않는다, DESIGN.md).
 */
export const glass = 'border border-white/50 bg-white/55 text-ink backdrop-blur-xl backdrop-saturate-150 '
  + 'shadow-[inset_0_1px_0_rgb(255_255_255/0.7),inset_0_0_0_0.5px_rgb(0_0_0/0.08)] hover:bg-white/70'

/**
 * 넘치지 않고 빠르게 다가가 부드럽게 멈추는 임계 감쇠 스프링 곡선을 CSS linear()로 근사한다.
 * 넘치는(출렁이는) 스프링은 펼칠 때 크기가 목표를 지나쳤다 돌아와 어색해서 쓰지 않는다.
 * linear()를 지원하지 않는 브라우저는 비슷한 감속 3차 베지어를 쓴다.
 */
function springEasing() {
  // x(s) = 1 - e^(-s)(1 + s). s = 9.23에서 0.999에 이르므로 그 구간을 계산해 마지막 점을 1로 맞춰도 튀지 않는다.
  const end = 9.23
  const samples = 48
  const points: string[] = []
  for (let i = 0; i <= samples; i++) {
    const s = (i / samples) * end
    points.push((i === samples ? 1 : 1 - Math.exp(-s) * (1 + s)).toFixed(4))
  }
  const linear = `linear(${points.join(', ')})`
  return typeof CSS !== 'undefined' && CSS.supports('animation-timing-function', linear)
    ? linear : 'cubic-bezier(0.22, 1, 0.36, 1)'
}

export const SPRING_DURATION = 600
export const SPRING_EASING = springEasing()
