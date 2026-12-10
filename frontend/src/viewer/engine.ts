import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark'
import {
  Clock, Color, MathUtils, Mesh, MeshBasicMaterial, PerspectiveCamera, Quaternion, Scene, Vector3, WebGLRenderer,
} from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { objectTransfer, type Transfer } from '@/media/api'
import { coreBounds } from './bounds'
import { CollisionWorld } from './collision'
import { MAX_METADATA_BYTES, parseSceneMeta, type SceneMeta } from './sceneMeta'

const MAX_PLY_BYTES = 256 * 1024 * 1024
const MAX_COLLISION_BYTES = 64 * 1024 * 1024
const MOVE_KEYS: Record<string, [number, number]> = {
  KeyW: [0, 1], ArrowUp: [0, 1], KeyS: [0, -1], ArrowDown: [0, -1],
  KeyA: [-1, 0], ArrowLeft: [-1, 0], KeyD: [1, 0], ArrowRight: [1, 0],
}
/** 높이 조절. 앞뒤 이동은 시선이 기울어도 수평을 유지하므로, 높이는 이 키로만 바뀐다. */
const VERTICAL_KEYS: Record<string, number> = { KeyE: 1, KeyQ: -1 }
/** 바닥·천장을 똑바로 보면 뒤집혀 보이지 않도록 위아래 시선 각도에 여유를 둔다. */
const PITCH_LIMIT = Math.PI / 2 - 0.05
/** 확대·축소는 카메라를 옮기지 않고 시야각만 바꾼다. 실내에서 뒤로 물러나 벽에 걸리지 않게 하기 위해서다. */
const DEFAULT_FOV = 60
const MIN_FOV = 30
const MAX_FOV = 90
/**
 * 메타데이터가 없을 때 쓰는 재구성 결과의 위쪽(PLY 좌표). Nerfstudio는 촬영 카메라들의 평균 위쪽 방향을 +z로
 * 정렬해 PLY를 내보낸다(orientation_method 기본값 up). 메타데이터가 있으면 floor.normal, 없으면 up을 쓴다.
 * 뷰어는 이 방향을 +y로 돌려 놓으며, 충돌 GLB도 같은 좌표계라 같은 회전을 준다.
 */
const DEFAULT_MODEL_UP = new Vector3(0, 0, 1)
const VIEWER_UP = new Vector3(0, 1, 0)
/** 막힌 시작 위치를 옮길 자리를 찾는 범위. 반지름 절반 간격으로 최대 반지름 8배까지, 16방향을 본다. */
const START_SEARCH_RINGS = 16
const START_SEARCH_DIRECTIONS = 16

export type CollisionState = 'none' | 'loaded' | 'failed'

/** 입력 중인 칸이나 다른 조작 요소에서는 이동 키를 가로채지 않는다. */
function isOtherControl(target: EventTarget | null, host: HTMLElement) {
  if (!(target instanceof HTMLElement) || target === host) return false
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
    || Boolean(target.closest('[role="radiogroup"], [role="slider"], [role="menu"], [role="listbox"]'))
}

/**
 * 3D 투어 장면. PLY(3DGS)와 충돌 데이터 GLB를 같은 좌표계로 겹쳐 둔다. 1인칭 시점이다.
 * - 마우스(한 손가락) 끌기는 제자리에서 좌우(yaw)·위아래(pitch)로 둘러보기다. 기울기(roll)는 항상 0이라 수평선이 유지된다.
 * - 휠(두 손가락 벌리기)은 시야각만 바꾼다. 카메라 위치는 바뀌지 않는다.
 * - WASD·방향키(모바일은 가상 조이패드)는 보는 방향을 바닥 평면에 내린 수평 이동, Q·E는 아래·위 이동이다.
 * 카메라 위치는 이동 입력으로만 바뀌고, 충돌 데이터가 있으면 벽 앞에서 멈춘다.
 * 모델의 위쪽(메타데이터의 바닥 법선 또는 up, 메타데이터가 없으면 +z)을 y 위로 돌려 놓는다. 메타데이터의 시작 카메라가 있으면 그 위치에서 그 수평 방향을
 * 보며 시작하고, 없으면 PLY 원점에서 -z 방향을 본다.
 */
export class ViewerEngine {
  private readonly host: HTMLElement
  private readonly keyTarget: HTMLElement | Window
  private readonly renderer: WebGLRenderer
  private readonly scene = new Scene()
  private readonly camera = new PerspectiveCamera(DEFAULT_FOV, 1, 0.01, 1000)
  private readonly clock = new Clock()
  private readonly keys = new Set<string>()
  private readonly stick = { x: 0, y: 0 }
  private spark?: SparkRenderer
  private mesh?: SplatMesh
  private world: CollisionWorld | null = null
  private helper?: Mesh
  private resize?: ResizeObserver
  private readonly start = { position: new Vector3(), yaw: 0, pitch: 0 }
  /** PLY 좌표를 장면 좌표로 바꾸는 회전. PLY와 충돌 GLB에 똑같이 준다. */
  private readonly modelRotation = new Quaternion().setFromUnitVectors(DEFAULT_MODEL_UP, VIEWER_UP)
  /** 시선 각도(라디안). yaw 0은 -z 방향, 양수는 왼쪽으로 돈다. pitch 양수는 위를 본다. */
  private yaw = 0
  private pitch = 0
  /** 화면을 누르고 있는 포인터의 직전 위치. 하나면 둘러보기, 둘이면 시야각 조절이다. */
  private readonly pointers = new Map<number, { x: number, y: number }>()
  private pinch: { distance: number, fov: number } | null = null
  private ready = false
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
    // 회전 순서를 yaw → pitch로 두어 기울기 없이 둘러본다.
    this.camera.rotation.order = 'YXZ'
    const canvas = this.renderer.domElement
    canvas.addEventListener('pointerdown', this.onPointerDown)
    canvas.addEventListener('pointermove', this.onPointerMove)
    canvas.addEventListener('pointerup', this.onPointerUp)
    canvas.addEventListener('pointercancel', this.onPointerUp)
    canvas.addEventListener('lostpointercapture', this.onPointerUp)
    // 페이지 안 미리보기에서 휠이 페이지를 스크롤하지 않게 막아야 하므로 passive가 아니어야 한다.
    canvas.addEventListener('wheel', this.onWheel, { passive: false })
    keyTarget.addEventListener('keydown', this.onKeyDown as EventListener)
    keyTarget.addEventListener('keyup', this.onKeyUp as EventListener)
    window.addEventListener('blur', this.onBlur)
    if (keyTarget !== window) keyTarget.addEventListener('focusout', this.onBlur)
  }

  async load(
    ply: Transfer, collision: Transfer | null, metadata: Transfer | null, signal: AbortSignal,
  ): Promise<CollisionState> {
    // 메타데이터는 PLY와 함께 받기 시작하고, 회전·시작 시점을 정할 때 기다린다.
    const metaRequest = metadata ? loadMeta(metadata, signal) : Promise.resolve(null)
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
    const sceneMeta = await metaRequest
    if (this.disposed || signal.aborted) return 'none'
    if (sceneMeta) this.modelRotation.setFromUnitVectors(sceneMeta.up, VIEWER_UP)
    mesh.quaternion.copy(this.modelRotation)
    // 방 밖으로 튄 점을 뺀 범위를 모델 크기로 쓴다(coreBounds). PLY 좌표 기준이므로 회전을 적용해 장면 좌표로 바꾼다.
    mesh.updateMatrixWorld(true)
    const bounds = coreBounds(mesh.numSplats, visit => mesh.forEachSplat((index, center) => visit(index, center)))
      .applyMatrix4(mesh.matrixWorld)
    const size = bounds.getSize(new Vector3()).length()
    if (!mesh.numSplats || !Number.isFinite(size) || size <= 0) throw new Error('표시할 수 있는 3DGS 데이터가 없습니다.')
    // 모델 크기에 맞춰 이동 속도와 충돌 반지름을 정한다. 실제 단위(미터)는 재구성 결과마다 다를 수 있다.
    this.speed = size * 0.2
    this.radius = size * 0.015
    if (sceneMeta?.start) {
      // 메타데이터의 시작 카메라는 실제 촬영 프레임이라 잘 재구성된 장면을 보며 시작한다. 시선은 수평으로 둔다.
      this.start.position.copy(mesh.localToWorld(sceneMeta.start.position.clone()))
      const forward = sceneMeta.start.forward.clone().applyQuaternion(this.modelRotation)
      this.start.yaw = Math.atan2(-forward.x, -forward.z)
    } else {
      // PLY 원점에서 수평으로 -z 방향을 바라보며 시작한다. Nerfstudio는 촬영 카메라 위치의 평균을 원점으로 옮기므로
      // (center_method 기본값 poses) 원점은 영상을 찍던 평균 위치·눈높이에 가깝고, 방 밖으로 튄 점의 영향을 받지 않는다.
      // 원점이 모델 범위 밖이면 다른 방식으로 만든 PLY로 보고 경계 상자 중앙에서 시작한다.
      const origin = mesh.localToWorld(new Vector3())
      this.start.position.copy(bounds.containsPoint(origin) ? origin : bounds.getCenter(new Vector3()))
    }
    this.camera.near = Math.max(0.001, size / 2000)
    this.camera.far = Math.max(100, size * 25)
    this.ready = true
    this.reset()

    const state = collision ? await this.loadCollision(collision, signal) : 'none'
    if (this.disposed || signal.aborted) return state
    this.keepStartClear()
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

  /** 처음 위치·시선·시야각으로 되돌린다. */
  reset() {
    if (!this.ready) return
    this.camera.position.copy(this.start.position)
    this.yaw = this.start.yaw
    this.pitch = this.start.pitch
    this.setFov(DEFAULT_FOV)
    this.applyLook()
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
    const canvas = this.renderer.domElement
    canvas.removeEventListener('pointerdown', this.onPointerDown)
    canvas.removeEventListener('pointermove', this.onPointerMove)
    canvas.removeEventListener('pointerup', this.onPointerUp)
    canvas.removeEventListener('pointercancel', this.onPointerUp)
    canvas.removeEventListener('lostpointercapture', this.onPointerUp)
    canvas.removeEventListener('wheel', this.onWheel)
    this.resize?.disconnect()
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
      // PLY와 같은 좌표계이므로 PLY와 같은 회전만 준다. fromScene이 월드 좌표로 합치고 원본 GLB 자원을 해제한다.
      gltf.scene.quaternion.copy(this.modelRotation)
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

  /**
   * 시작 위치가 충돌 메시와 반지름보다 가까우면(벽 속이나 벽에 붙은 자리) 첫 이동에 엉뚱한 쪽으로 밀려날 수 있다.
   * 그때는 같은 높이에서 가까운 거리부터 둘러보며 반지름만큼 비어 있는 첫 자리로 옮긴다. 가까운 자리부터 고르므로 보통
   * 같은 방 안이지만, 벽 너머가 먼저 비어 있으면 그쪽일 수 있다. 찾지 못하면 그대로 둔다.
   */
  private keepStartClear() {
    const world = this.world
    if (!world || world.clearance(this.start.position, this.radius) >= this.radius) return
    const from = this.start.position
    let clear: Vector3 | null = null
    const point = new Vector3()
    for (let ring = 1; ring <= START_SEARCH_RINGS && !clear; ring++) {
      const distance = ring * this.radius * 0.5
      for (let i = 0; i < START_SEARCH_DIRECTIONS; i++) {
        const angle = (i / START_SEARCH_DIRECTIONS) * Math.PI * 2
        point.set(from.x + Math.cos(angle) * distance, from.y, from.z + Math.sin(angle) * distance)
        if (world.clearance(point, this.radius) >= this.radius) { clear = point.clone(); break }
      }
    }
    if (!clear) return
    // 충돌 데이터를 받는 동안 사용자가 아직 움직이지 않았으면 카메라도 함께 옮긴다.
    if (this.camera.position.equals(from)) this.camera.position.copy(clear)
    this.start.position.copy(clear)
  }

  private fit() {
    if (!this.host.clientWidth || !this.host.clientHeight) return
    this.camera.aspect = this.host.clientWidth / this.host.clientHeight
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(this.host.clientWidth, this.host.clientHeight)
  }

  private tick() {
    if (!this.ready) return
    const dt = Math.min(this.clock.getDelta(), 0.1)
    let right = this.stick.x
    let forward = this.stick.y
    let vertical = 0
    for (const code of this.keys) {
      const move = MOVE_KEYS[code]
      if (move) { right += move[0]; forward += move[1] }
      vertical += VERTICAL_KEYS[code] ?? 0
    }
    const magnitude = Math.hypot(right, forward)
    if (magnitude > 1) { right /= magnitude; forward /= magnitude }
    vertical = MathUtils.clamp(vertical, -1, 1)
    if (magnitude > 0.01 || vertical !== 0) {
      // 앞·오른쪽은 pitch와 관계없이 yaw로만 정한다. 바닥이나 천장을 보며 걸어도 높이가 바뀌지 않는다.
      const ahead = new Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw))
      const side = new Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw))
      const sprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') ? 2 : 1
      const delta = ahead.multiplyScalar(forward).add(side.multiplyScalar(right))
      delta.y = vertical
      delta.multiplyScalar(this.speed * sprint * dt)
      const next = this.world ? this.world.moveSphere(this.camera.position, delta, this.radius)
        : this.camera.position.clone().add(delta)
      this.camera.position.copy(next)
    }
    this.renderer.render(this.scene, this.camera)
    if (import.meta.env.DEV && ++this.frame % 10 === 0) {
      // 개발 서버의 자동 확인용. 운영 빌드에는 들어가지 않는다.
      this.host.dataset.camera = this.camera.position.toArray().map(v => v.toFixed(3)).join(',')
    }
  }

  private applyLook() {
    this.pitch = MathUtils.clamp(this.pitch, -PITCH_LIMIT, PITCH_LIMIT)
    this.camera.rotation.set(this.pitch, this.yaw, 0)
  }

  private setFov(fov: number) {
    this.camera.fov = MathUtils.clamp(fov, MIN_FOV, MAX_FOV)
    this.camera.updateProjectionMatrix()
  }

  /** 포인터 수가 바뀌면 두 손가락 확대의 기준 거리를 새로 잡는다. 손가락 하나를 떼도 시점이 튀지 않는다. */
  private resetPinch() {
    const [a, b] = [...this.pointers.values()]
    this.pinch = a && b && this.pointers.size === 2
      ? { distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), fov: this.camera.fov }
      : null
  }

  private onPointerDown = (event: PointerEvent) => {
    if (!this.ready) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    // 페이지 안 미리보기는 뷰어를 누르면 키 입력을 받도록 포커스를 옮긴다.
    if (this.keyTarget instanceof HTMLElement) this.keyTarget.focus({ preventScroll: true })
    this.renderer.domElement.setPointerCapture(event.pointerId)
    this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
    this.resetPinch()
  }

  private onPointerMove = (event: PointerEvent) => {
    const previous = this.pointers.get(event.pointerId)
    if (!previous) return
    const current = { x: event.clientX, y: event.clientY }
    this.pointers.set(event.pointerId, current)
    if (this.pinch) {
      const [a, b] = [...this.pointers.values()]
      const distance = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y))
      // 손가락을 벌리면 확대(시야각 감소)한다.
      this.setFov(this.pinch.fov * this.pinch.distance / distance)
    } else if (this.pointers.size === 1) {
      // 끈 만큼 장면이 손가락을 따라오게 돈다. 화면 높이가 시야각 하나에 해당하므로 확대하면 더 세밀하게 돈다.
      const perPixel = MathUtils.degToRad(this.camera.fov) / Math.max(1, this.host.clientHeight)
      this.yaw += (current.x - previous.x) * perPixel
      this.pitch += (current.y - previous.y) * perPixel
      this.applyLook()
    }
  }

  private onPointerUp = (event: PointerEvent) => {
    if (!this.pointers.delete(event.pointerId)) return
    this.resetPinch()
  }

  private onWheel = (event: WheelEvent) => {
    if (!this.ready) return
    event.preventDefault()
    // 줄 단위로 오는 휠(일부 마우스·Firefox)은 픽셀로 환산한다.
    const pixels = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 16 : event.deltaY
    this.setFov(this.camera.fov * Math.exp(pixels * 0.001))
  }

  private onKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey || isOtherControl(event.target, this.host)) return
    if (MOVE_KEYS[event.code] || VERTICAL_KEYS[event.code] || event.code.startsWith('Shift')) {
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
/** 메타데이터를 받아 읽는다. 받지 못하거나 형식이 다르면 null이며, 뷰어는 기본 방향·시작 위치로 계속한다. */
async function loadMeta(transfer: Transfer, signal: AbortSignal): Promise<SceneMeta | null> {
  try {
    const buffer = await readCapped(transfer, MAX_METADATA_BYTES, signal)
    return parseSceneMeta(JSON.parse(new TextDecoder().decode(buffer)))
  } catch {
    return null
  }
}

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
