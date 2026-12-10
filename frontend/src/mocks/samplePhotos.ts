// mock 매물의 예시 사진. 실제 사진 파일을 저장소에 넣지 않도록 브라우저에서 단순한 방 그림을 JPEG로 그린다.
// 스토리지 handler(media.ts)가 올린 사진이 없을 때 여기서 찾는다. 그림마다 "예시 사진" 표시를 남긴다.

export type SampleScene = 'room' | 'kitchen' | 'bath' | 'view'

const sceneLabels: Record<SampleScene, string> = { room: '방', kitchen: '주방', bath: '욕실', view: '창밖' }
const palettes = [
  { wall: '#efe9e1', floor: '#c9a27e', accent: '#7d8b74' },
  { wall: '#e7ecef', floor: '#b7a593', accent: '#5f7a94' },
  { wall: '#f3eee6', floor: '#9e7b5c', accent: '#b5835a' },
  { wall: '#eceae6', floor: '#d1c3b1', accent: '#6f6a86' },
]

/** 키: `<listingId>/<photoId>.jpg`. 같은 장면·색 조합은 한 번만 그려 나눠 쓴다. */
const scenes = new Map<string, { scene: SampleScene; tone: number }>()
const drawn = new Map<string, Promise<Uint8Array>>()

/** 예시 사진을 등록하고 파일 이름을 돌려준다. */
export function registerSamplePhoto(listingId: string, photoId: string, scene: SampleScene, tone: number): string {
  const file = `${photoId}.jpg`
  scenes.set(`${listingId}/${file}`, { scene, tone: tone % palettes.length })
  return file
}

/** 사진이나 매물을 지우면 예시 사진도 스토리지에서 사라지게 한다. */
export function unregisterSamplePhoto(listingId: string, file: string) {
  scenes.delete(`${listingId}/${file}`)
}

/** 등록된 예시 사진이면 JPEG 바이트를, 아니면 null을 준다. */
export function samplePhotoBytes(listingId: string, file: string): Promise<Uint8Array> | null {
  const entry = scenes.get(`${listingId}/${file}`)
  if (!entry) return null
  const key = `${entry.scene}:${entry.tone}`
  if (!drawn.has(key)) {
    // 그리기에 실패하면 다음 요청에서 다시 그리도록 캐시에서 뺀다.
    drawn.set(key, draw(entry.scene, entry.tone).catch(error => { drawn.delete(key); throw error }))
  }
  return drawn.get(key)!
}

async function draw(scene: SampleScene, tone: number): Promise<Uint8Array> {
  const width = 800
  const height = 600
  const canvas = new OffscreenCanvas(width, height)
  const g = canvas.getContext('2d')
  if (!g) throw new Error('예시 사진을 그릴 수 없습니다.')
  const p = palettes[tone]
  const horizon = height * 0.68

  g.fillStyle = p.wall
  g.fillRect(0, 0, width, horizon)
  g.fillStyle = p.floor
  g.fillRect(0, horizon, width, height - horizon)
  // 벽과 바닥이 만나는 걸레받이
  g.fillStyle = 'rgba(0,0,0,0.08)'
  g.fillRect(0, horizon - 6, width, 6)

  if (scene === 'view') drawView(g, width, height)
  else {
    drawWindow(g, width * 0.58, height * 0.14, width * 0.3, height * 0.34)
    if (scene === 'room') drawRoom(g, p.accent, horizon)
    if (scene === 'kitchen') drawKitchen(g, p.accent, horizon)
    if (scene === 'bath') drawBath(g, horizon)
  }

  g.fillStyle = 'rgba(0,0,0,0.45)'
  g.fillRect(16, height - 52, 168, 36)
  g.fillStyle = '#fff'
  g.font = '600 18px system-ui, sans-serif'
  g.textBaseline = 'middle'
  g.fillText(`예시 사진 · ${sceneLabels[scene]}`, 30, height - 34)

  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 })
  return new Uint8Array(await blob.arrayBuffer())
}

type Ctx = OffscreenCanvasRenderingContext2D

function drawWindow(g: Ctx, x: number, y: number, w: number, h: number) {
  const sky = g.createLinearGradient(0, y, 0, y + h)
  sky.addColorStop(0, '#9cc7e6')
  sky.addColorStop(1, '#dcebf5')
  g.fillStyle = '#fff'
  g.fillRect(x - 8, y - 8, w + 16, h + 16)
  g.fillStyle = sky
  g.fillRect(x, y, w, h)
  g.fillStyle = '#fff'
  g.fillRect(x + w / 2 - 3, y, 6, h)
}

function drawRoom(g: Ctx, accent: string, horizon: number) {
  // 침대
  g.fillStyle = '#fafafa'
  g.fillRect(60, horizon - 40, 300, 90)
  g.fillStyle = accent
  g.fillRect(60, horizon - 10, 300, 60)
  g.fillStyle = '#8a6e55'
  g.fillRect(50, horizon - 110, 20, 170)
  // 책상
  g.fillStyle = '#a7896c'
  g.fillRect(470, horizon - 70, 220, 14)
  g.fillRect(480, horizon - 56, 10, 90)
  g.fillRect(670, horizon - 56, 10, 90)
}

function drawKitchen(g: Ctx, accent: string, horizon: number) {
  // 아래 수납장과 상판
  g.fillStyle = '#fbfbfb'
  g.fillRect(40, horizon - 110, 420, 150)
  g.fillStyle = '#d9d6d0'
  g.fillRect(36, horizon - 120, 428, 14)
  g.strokeStyle = 'rgba(0,0,0,0.12)'
  for (let x = 40; x < 460; x += 105) g.strokeRect(x, horizon - 106, 105, 146)
  // 인덕션
  g.fillStyle = '#2b2b2b'
  g.fillRect(300, horizon - 120, 110, 10)
  // 위 수납장
  g.fillStyle = accent
  g.fillRect(40, 80, 420, 110)
}

function drawBath(g: Ctx, horizon: number) {
  // 타일 벽
  g.strokeStyle = 'rgba(0,0,0,0.07)'
  for (let y = 0; y < horizon; y += 40) { g.beginPath(); g.moveTo(0, y); g.lineTo(800, y); g.stroke() }
  for (let x = 0; x < 800; x += 40) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, horizon); g.stroke() }
  // 세면대와 거울
  g.fillStyle = '#d7e3ea'
  g.fillRect(120, 110, 180, 150)
  g.fillStyle = '#ffffff'
  g.fillRect(100, horizon - 120, 220, 40)
  g.fillRect(190, horizon - 80, 40, 120)
}

function drawView(g: Ctx, width: number, height: number) {
  const sky = g.createLinearGradient(0, 0, 0, height * 0.7)
  sky.addColorStop(0, '#8fbfe2')
  sky.addColorStop(1, '#e6f0f6')
  g.fillStyle = sky
  g.fillRect(0, 0, width, height * 0.72)
  // 건물 실루엣
  const blocks = [[40, 260], [150, 200], [260, 300], [380, 180], [500, 240], [620, 160], [720, 280]]
  for (const [x, h] of blocks) {
    g.fillStyle = '#9aa7b2'
    g.fillRect(x, height * 0.72 - h, 90, h)
    g.fillStyle = 'rgba(255,255,255,0.5)'
    for (let wy = height * 0.72 - h + 16; wy < height * 0.72 - 16; wy += 28) {
      for (let wx = x + 12; wx < x + 80; wx += 24) g.fillRect(wx, wy, 12, 14)
    }
  }
  // 창틀
  g.fillStyle = '#ffffff'
  g.fillRect(0, height * 0.72, width, 16)
  g.fillRect(width / 2 - 6, 0, 12, height * 0.72)
}
