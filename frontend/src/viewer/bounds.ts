import { Box3, Vector3 } from 'three'

/** 축마다 양 끝에서 잘라 낼 점의 비율. */
const TRIM = 0.01
/** 정렬 비용을 일정하게 두기 위해 이보다 많으면 일정 간격으로 표본을 뽑는다. */
const MAX_SAMPLES = 200_000

/**
 * 3DGS 점 중심의 축별 1~99% 범위. 재구성 결과에는 방 밖으로 멀리 튄 점(floater)이 섞여 전체 경계 상자가
 * 실제 방보다 수십 배 커질 수 있다. 그 크기로 이동 속도·충돌 반지름을 정하면 카메라 구가 방보다 커져
 * 첫 이동에 벽 밖으로 밀려나므로, 소수의 튄 점을 뺀 범위를 쓴다. 좌표는 forEachCenter가 주는 좌표계 그대로다.
 */
export function coreBounds(
  count: number,
  forEachCenter: (visit: (index: number, center: Vector3) => void) => void,
): Box3 {
  const stride = Math.max(1, Math.ceil(count / MAX_SAMPLES))
  const capacity = Math.ceil(count / stride)
  const axes = [new Float32Array(capacity), new Float32Array(capacity), new Float32Array(capacity)]
  let length = 0
  forEachCenter((index, center) => {
    if (index % stride !== 0 || length >= capacity) return
    axes[0][length] = center.x
    axes[1][length] = center.y
    axes[2][length] = center.z
    length++
  })
  const box = new Box3()
  if (length === 0) return box
  const low = Math.floor(TRIM * (length - 1))
  const high = Math.ceil((1 - TRIM) * (length - 1))
  const [x, y, z] = axes.map(axis => axis.subarray(0, length).sort())
  box.min.set(x[low], y[low], z[low])
  box.max.set(x[high], y[high], z[high])
  return box
}
