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
/** 바닥·천장을 똑바로 보면 앞 방향을 정할 수 없으므로 시선 각도에 여유를 둔다. */
const POLAR_MARGIN = 0.05

export type CollisionState = 'none' | 'loaded' | 'failed'

/** 입력 중인 칸이나 다른 조작 요소에서는 이동 키를 가로채지 않는다. */
function isOtherControl(target: EventTarget | null, host: HTMLElement) {
  if (!(target instanceof HTMLElement) || target === host) return false
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
    || Boolean(target.closest('[role="radiogroup"], [role="slider"], [role="menu"], [role="listbox"]'))
}

/**
 * 3D 투어 장면. PLY(3DGS)와 충돌 데이터 GLB를 같은 좌표계로 겹쳐 둔다. 마우스(한 손가락) 끌기는 오르빗 시점
 * 전환, WASD·방향키(모바일은 가상 조이패드)는 보는 방향 기준의 수평 이동이다. 충돌 데이터가 있으면 이동과
 * 오르빗 모두 벽 앞에서 멈춘다. 시작 카메라는 아직 투어 데이터에 없어 모델 중앙(실내)에서 시작한다.
 */
export class ViewerEngine {
  private readonly host: HTMLElement
  private readonly keyTarget: HTMLElement | Window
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
  private readonly start = { position: new Vector3(), target: new Vector3() }
  /** 직전 프레임의 카메라 위치. 오르빗·확대로 움직인 경로가 벽을 지나는지 확인한다. */
  private readonly last = new Vector3()
  private speed = 1
  private radius = 0.05
  private frame = 0
  private disposed = false

  /** keyTarget이 window면 화면 어디서든, 요소면 그 요소에 포커스가 있을 때만 이동 키를 받는다. */
  constructor(host: HTMLElement, keyTarget: HTMLElement | Window) {
    this.host = host
    this.keyTarget = keyTarget
    this.renderer = new WebGLRenderer()
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5))
    this.scene.background = new Color('#000000')
    keyTarget.addEventListener('keydown', this.onKeyDown as EventListener)
    keyTarget.addEventListener('keyup', this.onKeyUp as EventListener)
    window.addEventListener('blur', this.onBlur)
    if (keyTarget !== window) keyTarget.addEventListener('focusout', this.onBlur)
  }

  async load(ply: Transfer, collision: Transfer | null, signal: AbortSignal): Promise<CollisionState> {
    const stream = await plyStream(ply, signal)
    if (this.disposed) { void stream.cancel(); return 'none' }
    this.host.appendChild(this.renderer.domElement)
    this.spark = new SparkRenderer({ renderer: this.renderer })
    this.scene.add(this.spark)
    const mesh = new SplatMesh({ stream, streamLength: ply.sizeBytes, fileName: 'room.ply', lod: false })
    this.mesh = mesh
    this.scene.add(mesh)
    try {
      await mesh.initialized
    } catch {
      throw new Error('PLY를 열 수 없습니다. 3DGS용 PLY 결과인지 확인하세요.')
    } finally {
      // 초기화를 기다리는 동안 닫혔으면 끝난 시점에 메시를 해제한다.
      if (this.disposed) mesh.dispose()
    }
    if (this.disposed || signal.aborted) return 'none'
    const bounds = mesh.getBoundingBox()
    const size = bounds.getSize(new Vector3()).length()
    if (!mesh.numSplats || !Number.isFinite(size) || size <= 0) throw new Error('표시할 수 있는 3DGS 데이터가 없습니다.')
    // 모델 크기에 맞춰 이동 속도와 충돌 반지름을 정한다. 실제 단위(미터)는 재구성 결과마다 다를 수 있다.
    this.speed = size * 0.2
    this.radius = size * 0.015
    // 실내 투어이므로 모델 중앙에서 시작해 바로 앞을 바라본다. 시선 중심을 가까이 두어 끌기가 둘러보기처럼 느껴진다.
    const center = bounds.getCenter(new Vector3())
    this.start.position.copy(center)
    this.start.target.copy(center).add(new Vector3(0, 0, -size * 0.05))
    this.camera.near = Math.max(0.001, size / 2000)
    this.camera.far = Math.max(100, size * 25)
    const controls = new OrbitControls(this.camera, this.renderer.domElement)
    controls.minDistance = size * 0.01
    controls.maxDistance = size * 1.5
    controls.minPolarAngle = POLAR_MARGIN
    controls.maxPolarAngle = Math.PI - POLAR_MARGIN
    controls.enablePan = false
    this.controls = controls
    this.reset()

    const state = collision ? await this.loadCollision(collision, signal) : 'none'
    if (this.disposed || signal.aborted) return state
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
    if (this.disposed) return
    this.disposed = true
    this.keyTarget.removeEventListener('keydown', this.onKeyDown as EventListener)
    this.keyTarget.removeEventListener('keyup', this.onKeyUp as EventListener)
    window.removeEventListener('blur', this.onBlur)
    if (this.keyTarget !== window) this.keyTarget.removeEventListener('focusout', this.onBlur)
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
      const buffer = await readCapped(transfer, MAX_COLLISION_BYTES, signal)
      const gltf = await new GLTFLoader().parseAsync(buffer, '')
      // PLY와 같은 좌표계를 쓰므로 변환 없이 같은 장면에 둔다. 원본 GLB 자원은 fromScene이 해제한다.
      const world = CollisionWorld.fromScene(gltf.scene)
      if (!world) throw new Error('no triangles')
      if (this.disposed || signal.aborted) {
        world.dispose()
        return 'none'
      }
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
      const up = this.camera.up
      // 보는 방향을 바닥 평면에 내려 앞·오른쪽을 정한다. 거의 수직으로 보면 화면 위쪽을 앞으로 쓴다.
      let ahead = this.camera.getWorldDirection(new Vector3()).projectOnPlane(up)
      if (ahead.lengthSq() < 1e-6) ahead = new Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion).projectOnPlane(up)
      ahead.normalize()
      const side = new Vector3().crossVectors(ahead, up).normalize()
      const sprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? 2 : 1
      const delta = ahead.multiplyScalar(forward).add(side.multiplyScalar(right)).multiplyScalar(this.speed * sprint * dt)
      const next = this.world ? this.world.moveSphere(this.camera.position, delta, this.radius)
        : this.camera.position.clone().add(delta)
      const moved = next.sub(this.camera.position)
      this.camera.position.add(moved)
      controls.target.add(moved)
      this.last.add(moved)
    }
    controls.update()
    if (this.world) this.keepCameraOnItsSideOfWalls(controls)
    this.last.copy(this.camera.position)
    this.renderer.render(this.scene, this.camera)
    if (import.meta.env.DEV && ++this.frame % 10 === 0) {
      // 개발 서버의 자동 확인용. 운영 빌드에는 들어가지 않는다.
      this.host.dataset.camera = this.camera.position.toArray().map(v => v.toFixed(3)).join(',')
    }
  }

  /**
   * 오르빗·확대로 카메라가 움직인 경로(직전 위치 → 새 위치)가 벽을 지나면 벽 앞에서 멈추고 시선을 다시 맞춘다.
   * 시선 중심은 가구나 벽 안에 있을 수 있으므로 시선 중심이 아니라 카메라가 지나간 길을 검사한다.
   */
  private keepCameraOnItsSideOfWalls(controls: OrbitControls) {
    if (!this.world) return
    const delta = this.camera.position.clone().sub(this.last)
    if (delta.lengthSq() < 1e-12) return
    this.camera.position.copy(this.world.moveSphere(this.last, delta, this.radius))
    this.camera.lookAt(controls.target)
  }

  private onKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey || isOtherControl(event.target, this.host)) return
    if (MOVE_KEYS[event.code] || event.code.startsWith('Shift')) {
      this.keys.add(event.code)
      // 방향키가 화면을 스크롤하지 않게 한다. 이동 키를 받는 동안에만 막는다.
      if (event.code.startsWith('Arrow')) event.preventDefault()
    }
  }

  private onKeyUp = (event: KeyboardEvent) => {
    this.keys.delete(event.code)
  }

  /** 창이나 뷰어에서 포커스가 빠지면 눌린 키가 풀리지 않은 채 계속 움직이지 않게 한다. */
  private onBlur = () => {
    this.keys.clear()
  }
}

function checkSize(transfer: Transfer, max: number) {
  if (!Number.isSafeInteger(transfer.sizeBytes) || transfer.sizeBytes <= 0 || transfer.sizeBytes > max) {
    throw new Error('파일 크기가 올바르지 않습니다.')
  }
}

/** PLY 전체를 별도 버퍼에 담지 않고, 뷰어에 넘기면서 실제 바이트 수를 확인한다. 크기는 요청 전에 확인한다. */
async function plyStream(transfer: Transfer, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
  checkSize(transfer, MAX_PLY_BYTES)
  const response = await objectTransfer(transfer, 'GET', undefined, signal)
  if (!response.body) throw new Error('PLY를 받지 못했습니다.')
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

/** 선언 크기를 넘는 순간 읽기를 멈춘다. 응답 전체를 먼저 메모리에 올리지 않는다. */
async function readCapped(transfer: Transfer, max: number, signal: AbortSignal): Promise<ArrayBuffer> {
  checkSize(transfer, max)
  const response = await objectTransfer(transfer, 'GET', undefined, signal)
  if (!response.body) throw new Error('파일을 받지 못했습니다.')
  const reader = response.body.getReader()
  const bytes = new Uint8Array(transfer.sizeBytes)
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (size + value.byteLength > transfer.sizeBytes) {
      void reader.cancel()
      throw new Error('Unexpected file size')
    }
    bytes.set(value, size)
    size += value.byteLength
  }
  if (size !== transfer.sizeBytes) throw new Error('Unexpected file size')
  return bytes.buffer
}
