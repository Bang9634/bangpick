import { Vector3 } from 'three'

/**
 * 재구성 결과 메타데이터(`room.meta.json`, schemaVersion 1)에서 뷰어가 쓰는 값. 좌표는 모두 PLY 좌표계다.
 * 이 파일은 아직 서비스 간 계약이 아니므로(파일의 purpose 필드) 필요한 필드만 읽고 형식이 다르면 무시한다.
 */
export type SceneMeta = {
  /** 장면의 위쪽 방향(단위 벡터). */
  up: Vector3
  /** 촬영 카메라 가운데 고른 시작 시점. 충돌 메시와 겹치지 않는다는 보장은 없다. */
  start: { position: Vector3; forward: Vector3 } | null
  /** 촬영 카메라 위치. 실제로 사람이 지나간 자리이므로 시작 위치가 막혔을 때 대신 쓸 후보다. */
  cameras: Vector3[]
}

function vector(value: unknown): Vector3 | null {
  if (!Array.isArray(value) || value.length !== 3) return null
  if (!value.every(item => typeof item === 'number' && Number.isFinite(item))) return null
  return new Vector3(value[0], value[1], value[2])
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null
}

/** 메타데이터 JSON을 읽는다. 버전이 다르거나 위쪽 방향이 없으면 null(기본 방향을 쓴다). */
export function parseSceneMeta(value: unknown): SceneMeta | null {
  const root = record(value)
  if (!root || root.schemaVersion !== 1) return null
  const up = vector(root.up)
  if (!up || up.lengthSq() < 1e-12) return null
  up.normalize()

  let start: SceneMeta['start'] = null
  const camera = record(root.startCamera)
  const position = vector(camera?.position)
  if (position) {
    // 수평 방향이 없으면 시선 방향에서 위쪽 성분을 뺀다.
    const forward = vector(camera?.horizontalForward) ?? vector(camera?.forward)
    if (forward) forward.addScaledVector(up, -forward.dot(up))
    if (forward && forward.lengthSq() > 1e-12) start = { position, forward: forward.normalize() }
  }

  const cameras: Vector3[] = []
  if (Array.isArray(root.registeredCameras)) {
    for (const item of root.registeredCameras) {
      const point = vector(record(item)?.position)
      if (point) cameras.push(point)
    }
  }
  return { up, start, cameras }
}
