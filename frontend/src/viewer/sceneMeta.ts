import { MathUtils, Vector3 } from 'three'

/** Worker와 같은 기준. 바닥 법선이 up에서 이보다 더 기울면 잘못 찾은 평면으로 보고 up을 쓴다. */
const MAX_FLOOR_TILT_COS = Math.cos(MathUtils.degToRad(30))
/** 계약의 메타데이터 선언 크기 상한(65,536 byte). 이보다 크면 읽지 않는다. */
export const MAX_METADATA_BYTES = 64 * 1024

/**
 * 장면 메타데이터(`room.meta.json`, schemaVersion 1)에서 뷰어가 쓰는 값. 좌표는 모두 PLY 좌표계다.
 * 형식은 [메타데이터 파일 계약](../../../contracts/README.md#메타데이터-파일)을 따른다.
 */
export type SceneMeta = {
  /** 화면 위쪽으로 둘 방향(단위 벡터). 유효한 floor.normal이 있으면 그 값, 없으면 up이다. */
  up: Vector3
  /** up이 바닥 법선에서 왔는지. false면 촬영 카메라 평균 위쪽(up)이라 바닥이 조금 기울어 보일 수 있다. */
  floorAligned: boolean
  /** 촬영 카메라 가운데 고른 시작 시점. 시선은 위쪽 성분을 뺀 수평 방향이다. 충돌 없는 위치라는 보장은 없다. */
  start: { position: Vector3; forward: Vector3 } | null
}

function vector(value: unknown): Vector3 | null {
  if (!Array.isArray(value) || value.length !== 3) return null
  if (!value.every(item => typeof item === 'number' && Number.isFinite(item))) return null
  return new Vector3(value[0], value[1], value[2])
}

function unit(value: unknown): Vector3 | null {
  const result = vector(value)
  return result && result.lengthSq() > 1e-12 ? result.normalize() : null
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null
}

/** 메타데이터 JSON을 읽는다. 버전이 다르거나 up이 없으면 null(뷰어는 기본 방향·시작 위치를 쓴다). */
export function parseSceneMeta(value: unknown): SceneMeta | null {
  const root = record(value)
  if (!root || root.schemaVersion !== 1) return null
  const reported = unit(root.up)
  if (!reported) return null

  // 계약: 유효한 floor.normal을 먼저 쓰고, 없으면 up으로 대체한다.
  const floorNormal = unit(record(root.floor)?.normal)
  const floorAligned = floorNormal !== null && floorNormal.dot(reported) >= MAX_FLOOR_TILT_COS
  const up = floorAligned ? floorNormal : reported

  let start: SceneMeta['start'] = null
  const camera = record(root.startCamera)
  const position = vector(camera?.position)
  const forward = vector(camera?.forward)
  if (position && forward) {
    forward.addScaledVector(up, -forward.dot(up))
    if (forward.lengthSq() > 1e-12) start = { position, forward: forward.normalize() }
  }
  return { up, floorAligned, start }
}
