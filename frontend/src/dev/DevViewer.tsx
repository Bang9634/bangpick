import { lazy, Suspense, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import type { SceneFiles, Transfer } from '@/media/api'
import { MAX_METADATA_BYTES, parseSceneMeta } from '@/viewer/sceneMeta'
import { DEV_HOME } from './navigation'

const TourViewer = lazy(() => import('@/viewer/TourViewer'))

/**
 * 뷰어는 스토리지 임시 URL(https)만 받으므로, 로컬 파일을 가짜 https 주소로 넘기고 이 페이지가 열려 있는 동안만
 * 그 주소의 fetch를 가로채 파일 본문으로 응답한다. 운영 뷰어·전송 코드는 바꾸지 않는다.
 */
const localOrigin = 'https://local-file.bangpick.invalid'
const localFiles = new Map<string, File>()

function useLocalFileFetch() {
  useEffect(() => {
    const original = window.fetch
    window.fetch = (input, init) => {
      const href = input instanceof Request ? input.url : String(input)
      const file = href.startsWith(`${localOrigin}/`) ? localFiles.get(href) : undefined
      if (file) return Promise.resolve(new Response(file, { headers: { 'Content-Length': String(file.size) } }))
      return original(input, init)
    }
    return () => { window.fetch = original }
  }, [])
}

function localTransfer(file: File, name: string): Transfer {
  const url = `${localOrigin}/${crypto.randomUUID()}/${name}`
  localFiles.set(url, file)
  return { url, method: 'GET', expiresAt: new Date(Date.now() + 86_400_000).toISOString(), sizeBytes: file.size }
}

export function DevViewer() {
  useLocalFileFetch()
  const [ply, setPly] = useState<File | null>(null)
  const [collision, setCollision] = useState<File | null>(null)
  const [meta, setMeta] = useState<File | null>(null)
  const [scene, setScene] = useState<SceneFiles | null>(null)
  const [metaNote, setMetaNote] = useState('')

  async function open() {
    localFiles.clear()
    setMetaNote(meta ? await describeMeta(meta) : '')
    setScene({
      ply: localTransfer(ply!, 'room.ply'),
      collision: collision ? localTransfer(collision, 'room.collision.glb') : null,
      metadata: meta ? localTransfer(meta, 'room.meta.json') : null,
    })
  }

  return (
    <>
      <p><Link to={DEV_HOME}>← 개발 테스트</Link></p>
      <h1>로컬 파일 뷰어</h1>
      <p>내 컴퓨터의 PLY·충돌 GLB·메타데이터 JSON을 업로드 없이 투어 뷰어로 엽니다. 파일은 브라우저 밖으로 나가지 않습니다.</p>
      <section aria-labelledby="local-files">
        <h2 id="local-files">파일 선택</h2>
        <label className="mt-3 block text-sm">PLY (필수)
          <input className="block" type="file" accept=".ply" onChange={event => setPly(event.target.files?.[0] ?? null)} />
        </label>
        <label className="mt-3 block text-sm">충돌 GLB (선택)
          <input className="block" type="file" accept=".glb"
            onChange={event => setCollision(event.target.files?.[0] ?? null)} />
        </label>
        <label className="mt-3 block text-sm">메타데이터 JSON (선택)
          <input className="block" type="file" accept=".json,application/json"
            onChange={event => setMeta(event.target.files?.[0] ?? null)} />
        </label>
        <div className="dev-actions mt-3">
          <Button type="button" variant="outline" onClick={() => void open()} disabled={!ply}>{scene ? '다시 열기' : '뷰어 열기'}</Button>
          {scene && (
            <span className="text-sm">
              PLY {(scene.ply.sizeBytes / 1024 / 1024).toFixed(1)} MiB
              {scene.collision ? ` · GLB ${(scene.collision.sizeBytes / 1024 / 1024).toFixed(1)} MiB` : ' · 충돌 데이터 없음'}
            </span>
          )}
        </div>
        {metaNote && <p className="mt-2 text-sm" role="status">{metaNote}</p>}
      </section>
      {scene && (
        <div className="dev-media-preview">
          <Suspense fallback={<p role="status">뷰어를 불러오는 중…</p>}>
            <TourViewer key={scene.ply.url} ply={scene.ply} collision={scene.collision} metadata={scene.metadata}
              ariaLabel="로컬 파일 미리보기" />
          </Suspense>
        </div>
      )}
    </>
  )
}

/** 뷰어가 메타데이터에서 무엇을 읽는지 화면에 적는다. 뷰어는 같은 파서를 쓰고, 읽지 못하면 기본값으로 연다. */
async function describeMeta(file: File): Promise<string> {
  if (file.size > MAX_METADATA_BYTES) {
    return `메타데이터가 계약 상한(${MAX_METADATA_BYTES.toLocaleString()} byte)보다 커서 기본 방향과 시작 위치로 엽니다.`
  }
  try {
    const meta = parseSceneMeta(JSON.parse(await file.text()))
    if (!meta) return '메타데이터 형식이 달라(schemaVersion 1·up 필요) 기본 방향과 시작 위치로 엽니다.'
    const fixed = (v: { x: number, y: number, z: number }) => [v.x, v.y, v.z].map(n => n.toFixed(3)).join(', ')
    const tilt = (Math.acos(Math.min(1, Math.abs(meta.up.z))) * 180 / Math.PI).toFixed(1)
    return `메타데이터 적용: 위쪽 (${fixed(meta.up)}) ${meta.floorAligned ? `바닥 법선, +z에서 ${tilt}°` : 'up 값(바닥 추정 없음)'}`
      + ` · 시작 ${meta.start ? `(${fixed(meta.start.position)})` : '없음(PLY 원점)'}`
  } catch {
    return 'JSON을 읽지 못해 기본 방향과 시작 위치로 엽니다.'
  }
}
