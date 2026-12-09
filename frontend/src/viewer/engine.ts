import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark'
import {
  Clock, Color, Mesh, MeshBasicMaterial, PerspectiveCamera, Scene, Vector3, WebGLRenderer,
} from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { objectTransfer, type Transfer } from '@/media/api'
import { CollisionWorld } from './collision'

const MAX_PLY_BYTES = 256 * 1024 * 1024
const MAX_COLLISION_BYTES = 64 * 1024 * 1024
const MOVE_KEYS: Record<string, [number, number]> = {
  KeyW: [0, 1], ArrowUp: [0, 1], KeyS: [0, -1], ArrowDown: [0, -1],
  KeyA: [-1, 0], ArrowLeft: [-1, 0], KeyD: [1, 0], ArrowRight: [1, 0],
}

export type CollisionState = 'none' | 'loaded' | 'failed'

/** 입력 중인 칸에서는 이동 키를 가로채지 않는다. */
function isTyping(target: EventTarget | null) {
  return target instanceof HTMLElement
    && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
}

/**
 * 3D 투어 장면. PLY(3DGS)와 충돌 데이터 GLB를 같은 좌표계로 겹쳐 둔다. 마우스(한 손가락) 끌기는 오르빗 시점
 * 전환, WASD·방향키(모바일은 가상 조이패드)는 보는 방향 기준의 수평 이동이다. 충돌 데이터가 있으면 이동과
 * 오르빗 모두 벽 앞에서 멈춘다. 시작 카메라는 아직 투어 데이터에 없어 모델 전체가 보이는 위치에서 시작한다.
 */
export class ViewerEngine {
  private readonly renderer: WebGLRenderer
  private readonly scene = new Scene()
  private readonly camera = new PerspectiveCamera(60, 1, 0.01, 1000)
  private readonly clock = new Clock()
  private readonly keys = new Set<string>()
  private readonly stick = { x: 0, y: 0 }
  private spark?: SparkRenderer
  private mesh?: SplatMesh
  private controls?: OrbitControls
  private world: CollisionWorld | null = null
  private helper?: Mesh
  private resize?: ResizeObserver
  private start = { position: new Vector3(), target: new Vector3() }
  private speed = 1
  private radius = 0.05
  private frame = 0
  /** 직전 프레임의 카메라 위치. 오르빗·확대로 움직인 경로가 벽을 지나는지 확인한다. */
  private readonly last = new Vector3()

  private readonly host: HTMLElement

  constructor(host: HTMLElement) {
    this.host = host
    this.renderer = new WebGLRenderer()
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5))
    this.scene.background = new Color('#000000')
    window.addEventListener('keydown', this.onKeyDown)
    window.addEventListener('keyup', this.onKeyUp)
    window.addEventListener('blur', this.onBlur)
  }

  async load(ply: Transfer, collision: Transfer | null, signal: AbortSignal): Promise<CollisionState> {
    const stream = await plyStream(ply, signal)
    this.host.appendChild(this.renderer.domElement)
    this.spark = new SparkRenderer({ renderer: this.renderer })
    this.scene.add(this.spark)
    this.mesh = new SplatMesh({ stream, streamLength: ply.sizeBytes, fileName: 'room.ply', lod: false })
    this.scene.add(this.mesh)
    try {
      await this.mesh.initialized
    } catch {
      throw new Error('PLY를 열 수 없습니다. 3DGS용 PLY 결과인지 확인하세요.')
    }
    if (signal.aborted) return 'none'
    const bounds = this.mesh.getBoundingBox()
    const size = bounds.getSize(new Vector3()).length()
    if (!this.mesh.numSplats || !Number.isFinite(size) || size <= 0) throw new Error('표시할 수 있는 3DGS 데이터가 없습니다.')
    // 모델 크기에 맞춰 이동 속도와 충돌 반지름을 정한다. 실제 단위(미터)는 재구성 결과마다 다를 수 있다.
    this.speed = size * 0.25
    this.radius = size * 0.015
    const center = bounds.getCenter(new Vector3())
    this.start.position.copy(center).addScaledVector(new Vector3(0.55, 0.35, 1), size)
    this.start.target.copy(center)
    this.camera.near = Math.max(0.001, size / 1000)
    this.camera.far = Math.max(100, size * 25)
    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.minDistance = size * 0.02
    this.controls.maxDistance = size * 3
    this.controls.enablePan = false
    this.reset()

    const state = collision ? await this.loadCollision(collision, signal) : 'none'
    if (signal.aborted) return state
    this.resize = new ResizeObserver(() => this.fit())
    this.resize.observe(this.host)
    this.fit()
    this.clock.start()
    this.renderer.setAnimationLoop(() => this.tick())
    return state
  }

  /** 가상 조이패드 입력. x는 오른쪽, y는 앞쪽이며 각각 -1~1이다. */
  setStick(x: number, y: number) {
    this.stick.x = x
    this.stick.y = y
  }

  /** 처음 위치와 시선으로 되돌린다. */
  reset() {
    if (!this.controls) return
    this.camera.position.copy(this.start.position)
    this.controls.target.copy(this.start.target)
    this.controls.update()
    this.last.copy(this.camera.position)
  }

  setCollisionVisible(visible: boolean) {
    if (this.helper) this.helper.visible = visible
  }

  dispose() {
    window.removeEventListener('keydown', this.onKeyDown)
    window.removeEventListener('keyup', this.onKeyUp)
    window.removeEventListener('blur', this.onBlur)
    this.resize?.disconnect()
    this.controls?.dispose()
    this.renderer.setAnimationLoop(null)
    if (this.mesh?.isInitialized) this.mesh.dispose()
    this.world?.dispose()
    ;(this.helper?.material as MeshBasicMaterial | undefined)?.dispose()
    this.spark?.dispose()
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }

  private async loadCollision(transfer: Transfer, signal: AbortSignal): Promise<CollisionState> {
    try {
      if (!Number.isSafeInteger(transfer.sizeBytes) || transfer.sizeBytes <= 0 || transfer.sizeBytes > MAX_COLLISION_BYTES) {
        throw new Error('collision size')
      }
      const response = await objectTransfer(transfer, 'GET', undefined, signal)
      const buffer = await response.arrayBuffer()
      if (buffer.byteLength !== transfer.sizeBytes) throw new Error('collision size')
      const gltf = await new GLTFLoader().parseAsync(buffer, '')
      // PLY와 같은 좌표계를 쓰므로 변환 없이 같은 장면에 둔다.
      const world = CollisionWorld.fromScene(gltf.scene)
      if (!world) throw new Error('no triangles')
      this.world = world
      this.helper = new Mesh(world.geometry, new MeshBasicMaterial({
        color: '#2997ff', wireframe: true, transparent: true, opacity: 0.35,
      }))
      this.helper.visible = false
      this.scene.add(this.helper)
      return 'loaded'
    } catch {
      // 충돌 데이터가 없어도 장면은 볼 수 있으므로 자유 이동으로 계속한다.
      return signal.aborted ? 'none' : 'failed'
    }
  }

  private fit() {
    if (!this.host.clientWidth || !this.host.clientHeight) return
    this.camera.aspect = this.host.clientWidth / this.host.clientHeight
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(this.host.clientWidth, this.host.clientHeight)
  }

  private tick() {
    const controls = this.controls
    if (!controls) return
    const dt = Math.min(this.clock.getDelta(), 0.1)
    let right = this.stick.x
    let forward = this.stick.y
    for (const code of this.keys) {
      const move = MOVE_KEYS[code]
      if (move) { right += move[0]; forward += move[1] }
    }
    const magnitude = Math.hypot(right, forward)
    if (magnitude > 1) { right /= magnitude; forward /= magnitude }
    if (magnitude > 0.01) {
      // 보는 방향을 바닥 평면에 내려 앞·오른쪽을 정한다. 높이는 바꾸지 않는다.
      const ahead = this.camera.getWorldDirection(new Vector3()).projectOnPlane(this.camera.up).normalize()
      const side = new Vector3().crossVectors(ahead, this.camera.up).normalize()
      const sprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? 2 : 1
      let delta = ahead.multiplyScalar(forward).add(side.multiplyScalar(right)).multiplyScalar(this.speed * sprint * dt)
      if (this.world) delta = this.world.move(this.camera.position, delta, this.radius)
      this.camera.position.add(delta)
      controls.target.add(delta)
      this.last.add(delta)
    }
    controls.update()
    if (this.world) this.keepCameraOnItsSideOfWalls()
    this.last.copy(this.camera.position)
    this.renderer.render(this.scene, this.camera)
    if (import.meta.env.DEV && ++this.frame % 10 === 0) {
      // 개발 서버의 자동 확인용. 운영 빌드에는 들어가지 않는다.
      this.host.dataset.camera = this.camera.position.toArray().map(v => v.toFixed(3)).join(',')
    }
  }

  /**
   * 오르빗·확대로 카메라가 움직인 경로(직전 위치 → 새 위치)가 벽을 지나면 벽 앞에서 멈춘다.
   * 시선 중심은 가구나 벽 안에 있을 수 있으므로 시선 중심이 아니라 카메라가 지나간 길을 검사한다.
   */
  private keepCameraOnItsSideOfWalls() {
    if (!this.world) return
    const delta = this.camera.position.clone().sub(this.last)
    if (delta.lengthSq() < 1e-12) return
    this.camera.position.copy(this.last).add(this.world.move(this.last, delta, this.radius))
  }

  private onKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return
    if (MOVE_KEYS[event.code] || event.code.startsWith('Shift')) {
      this.keys.add(event.code)
      // 방향키가 화면을 스크롤하지 않게 한다.
      if (event.code.startsWith('Arrow')) event.preventDefault()
    }
  }

  private onKeyUp = (event: KeyboardEvent) => {
    this.keys.delete(event.code)
  }

  /** 창을 벗어나면 눌린 키가 풀리지 않은 채 계속 움직이지 않게 한다. */
  private onBlur = () => {
    this.keys.clear()
  }
}

/** PLY 전체를 별도 버퍼에 담지 않고, 뷰어에 넘기면서 실제 바이트 수를 확인한다. */
async function plyStream(transfer: Transfer, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
  const response = await objectTransfer(transfer, 'GET', undefined, signal)
  if (!response.body || !Number.isSafeInteger(transfer.sizeBytes)
      || transfer.sizeBytes <= 0 || transfer.sizeBytes > MAX_PLY_BYTES) {
    throw new Error('PLY 크기가 올바르지 않습니다.')
  }
  let size = 0
  return response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength
      if (size > transfer.sizeBytes) throw new Error('Unexpected PLY size')
      controller.enqueue(chunk)
    },
    flush() {
      if (size !== transfer.sizeBytes) throw new Error('Unexpected PLY size')
    },
  }))
}
