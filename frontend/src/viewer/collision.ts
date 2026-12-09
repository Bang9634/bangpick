import { BufferAttribute, BufferGeometry, DoubleSide, Mesh, Ray, Vector3, type Object3D } from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { MeshBVH } from 'three-mesh-bvh'

/**
 * 충돌 데이터 GLB의 삼각형으로 카메라 이동을 막는다(결정 0011). 카메라는 반지름 radius인 구로 보고,
 * 이동 방향으로 광선을 쏘아 벽 앞에서 멈추거나 벽을 따라 미끄러지게 한다.
 * 시각 모델(3DGS)과 충돌 데이터는 별개이며, 충돌 데이터가 장면과 어긋나면 이동 제한도 어긋난다.
 */
export class CollisionWorld {
  private readonly bvh: MeshBVH
  readonly geometry: BufferGeometry
  private readonly ray = new Ray()
  private readonly direction = new Vector3()

  private constructor(geometry: BufferGeometry) {
    this.geometry = geometry
    this.bvh = new MeshBVH(geometry)
  }

  /** GLB 장면의 모든 메시를 월드 좌표로 합친다. 삼각형이 없으면 null. */
  static fromScene(root: Object3D): CollisionWorld | null {
    root.updateMatrixWorld(true)
    const parts: BufferGeometry[] = []
    root.traverse(object => {
      if (!(object instanceof Mesh)) return
      const source = object.geometry as BufferGeometry
      const position = source.getAttribute('position')
      if (!position) return
      // 위치만 남기고 인덱스를 풀어 서로 다른 메시를 합칠 수 있게 한다.
      const flat = (source.index ? source.toNonIndexed() : source.clone())
      const only = new BufferGeometry()
      only.setAttribute('position', new BufferAttribute(Float32Array.from(flat.getAttribute('position').array), 3))
      only.applyMatrix4(object.matrixWorld)
      parts.push(only)
      flat.dispose()
    })
    if (parts.length === 0) return null
    const merged = parts.length === 1 ? parts[0] : mergeGeometries(parts)
    if (!merged || merged.getAttribute('position').count < 3) return null
    return new CollisionWorld(merged)
  }

  /** from에서 dir 방향(단위 벡터)으로 가장 가까운 벽까지의 거리. far 안에 없으면 Infinity. */
  distance(from: Vector3, dir: Vector3, far: number): number {
    this.ray.origin.copy(from)
    this.ray.direction.copy(dir)
    const hit = this.bvh.raycastFirst(this.ray, DoubleSide, 0, far)
    return hit ? hit.distance : Infinity
  }

  /**
   * from에서 delta만큼 움직이되 벽 앞(radius)에서 멈춘다. 벽에 막히면 벽면을 따라 남은 이동을 한 번 더
   * 시도해 미끄러지게 한다. 실제로 움직일 벡터를 돌려준다.
   */
  move(from: Vector3, delta: Vector3, radius: number): Vector3 {
    const length = delta.length()
    if (length < 1e-9) return new Vector3()
    this.direction.copy(delta).divideScalar(length)
    this.ray.origin.copy(from)
    this.ray.direction.copy(this.direction)
    const hit = this.bvh.raycastFirst(this.ray, DoubleSide, 0, length + radius)
    if (!hit) return delta.clone()
    const allowed = Math.max(0, hit.distance - radius)
    const moved = this.direction.clone().multiplyScalar(allowed)
    const normal = hit.face?.normal?.clone()
    if (!normal) return moved
    // 면 법선은 메시 기준이므로 월드 좌표 그대로(합칠 때 변환을 적용함) 쓴다. 이동 반대쪽을 향하게 맞춘다.
    if (normal.dot(this.direction) > 0) normal.negate()
    const remaining = delta.clone().sub(moved)
    const slide = remaining.sub(normal.multiplyScalar(remaining.dot(normal)))
    if (slide.lengthSq() < 1e-12) return moved
    const start = from.clone().add(moved)
    const slideLength = slide.length()
    const slideDir = slide.clone().divideScalar(slideLength)
    const block = this.distance(start, slideDir, slideLength + radius)
    return moved.add(slideDir.multiplyScalar(Math.max(0, Math.min(slideLength, block - radius))))
  }

  dispose() {
    this.geometry.dispose()
  }
}
