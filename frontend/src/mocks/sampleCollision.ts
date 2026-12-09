import { BoxGeometry, Mesh, MeshBasicMaterial, Scene } from 'three'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'

// 뷰어 확인용 가짜 충돌 데이터. samplePly.ts의 정육면체(한 변 2, 원점 중심)와 같은 위치의 상자 GLB다.
let cached: Promise<Uint8Array> | null = null

export function sampleCollision(): Promise<Uint8Array> {
  cached ??= new GLTFExporter().parseAsync(
    new Scene().add(new Mesh(new BoxGeometry(2, 2, 2), new MeshBasicMaterial())), { binary: true },
  ).then(result => new Uint8Array(result as ArrayBuffer))
  return cached
}
