import { BufferAttribute, BufferGeometry, Mesh, Vector3, type Material, type Object3D } from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { MeshBVH, type HitPointInfo } from 'three-mesh-bvh'

const MAX_STEPS = 64
const PUSH_ITERATIONS = 4

/**
 * 충돌 데이터 GLB의 삼각형으로 카메라 이동을 막는다(결정 0011). 카메라는 반지름 radius인 구다.
 * 이동을 반지름 절반 이하의 작은 단계로 나누고, 단계마다 가장 가까운 면에서 반지름만큼 밀어낸다.
 * 그래서 비스듬한 접근·모서리·문틀에서도 반지름이 지켜지고, 벽을 따라 미끄러진다.
 * 시각 모델(3DGS)과 충돌 데이터는 별개이며, 충돌 데이터가 장면과 어긋나면 이동 제한도 어긋난다.
 */
export class CollisionWorld {
  private readonly bvh: MeshBVH
  readonly geometry: BufferGeometry
  private readonly hit: HitPointInfo = { point: new Vector3(), distance: 0, faceIndex: 0 }

  private constructor(geometry: BufferGeometry) {
    this.geometry = geometry
    this.bvh = new MeshBVH(geometry)
  }

  /** GLB 장면의 모든 메시를 월드 좌표로 합친다. 원본 지오메트리·재질은 해제한다. 삼각형이 없으면 null. */
  static fromScene(root: Object3D): CollisionWorld | null {
    root.updateMatrixWorld(true)
    const parts: BufferGeometry[] = []
    const sources = new Set<BufferGeometry>()
    const materials = new Set<Material>()
    root.traverse(object => {
      if (!(object instanceof Mesh)) return
      const source = object.geometry as BufferGeometry
      sources.add(source)
      for (const material of [object.material].flat()) if (material) materials.add(material as Material)
      if (!source.getAttribute('position')) return
      // 위치만 남기고 인덱스를 풀어 서로 다른 메시를 합칠 수 있게 한다.
      const flat = source.index ? source.toNonIndexed() : source
      const only = new BufferGeometry()
      only.setAttribute('position', new BufferAttribute(Float32Array.from(flat.getAttribute('position').array), 3))
      only.applyMatrix4(object.matrixWorld)
      parts.push(only)
      if (flat !== source) flat.dispose()
    })
    sources.forEach(geometry => geometry.dispose())
    materials.forEach(material => material.dispose())
    if (parts.length === 0) return null
    const merged = parts.length === 1 ? parts[0] : mergeGeometries(parts)
    if (parts.length > 1) parts.forEach(part => part.dispose())
    if (!merged) return null
    if (merged.getAttribute('position').count < 3) {
      merged.dispose()
      return null
    }
    return new CollisionWorld(merged)
  }

  /** from에 있는 구를 delta만큼 옮긴 새 위치. 벽에 막히면 벽 앞에 멈추거나 벽을 따라 미끄러진다. */
  moveSphere(from: Vector3, delta: Vector3, radius: number): Vector3 {
    const position = from.clone()
    const length = delta.length()
    if (length < 1e-9) return position
    const steps = Math.min(MAX_STEPS, Math.max(1, Math.ceil(length / (radius * 0.5))))
    const step = delta.clone().divideScalar(steps)
    const before = new Vector3()
    for (let i = 0; i < steps; i++) {
      before.copy(position)
      position.add(step)
      this.pushOut(position, radius, before)
    }
    return position
  }

  /** 구가 면에 파고들었으면 가장 가까운 점에서 반지름만큼 떨어지도록 밀어낸다. 방향을 알 수 없으면 되돌린다. */
  private pushOut(position: Vector3, radius: number, fallback: Vector3) {
    for (let i = 0; i < PUSH_ITERATIONS; i++) {
      const hit = this.bvh.closestPointToPoint(position, this.hit, 0, radius)
      if (!hit || hit.distance >= radius) return
      if (hit.distance < 1e-7) {
        position.copy(fallback)
        return
      }
      const away = position.clone().sub(hit.point).divideScalar(hit.distance)
      position.copy(hit.point).addScaledVector(away, radius)
    }
  }

  /** point에서 가장 가까운 면까지의 거리. max보다 멀면 max다. */
  clearance(point: Vector3, max: number): number {
    const hit = this.bvh.closestPointToPoint(point, this.hit, 0, max)
    return hit ? Math.min(hit.distance, max) : max
  }

  dispose() {
    this.geometry.dispose()
  }
}
