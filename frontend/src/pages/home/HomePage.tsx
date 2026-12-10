import { Link } from 'react-router'
import { buttonVariants } from '@/components/ui/button'
import { useReducedMotion } from './motion'
import { RoomTurntable } from './RoomTurntable'
import { SplatRoom } from './SplatRoom'
import { CaptureArt, ExploreArt, ReconstructArt } from './StepArt'
import './home.css'

const steps = [
  { title: '촬영', body: '등록자가 방 안을 천천히 이동하면서 반대편 벽을 향해 휴대폰으로 촬영해 올립니다.', Art: CaptureArt },
  { title: '재구성', body: '영상에서 장면을 고르고 카메라 위치를 찾은 뒤, 작은 점을 쌓아 방을 3D로 만듭니다.', Art: ReconstructArt },
  { title: '둘러보기', body: '등록자가 결과를 확인하고 공개하면, 방문자가 지도에서 매물을 골라 둘러봅니다.', Art: ExploreArt },
]

const notes = [
  { title: '보이는 모습을 담습니다', body: '3D 장면은 촬영한 모습을 재현한 것으로, 실제 치수나 벽 위치를 보장하지 않습니다. 찍지 않은 곳은 비어 보일 수 있습니다.' },
  { title: '위치는 대략적으로', body: '지도에는 정확한 주소 대신 약 1km 범위의 근사 위치만 표시합니다.' },
  { title: '검수한 결과만 공개', body: '재구성 결과는 등록자가 확인하고 승인한 것만 방문자에게 보입니다.' },
]

/**
 * 소개 화면. 밝은 면 → 어두운 면 → 회색 면 → 밝은 면 → 어두운 면 → 바닥글 순서로 구역을 나눈다.
 * 그림은 모두 설명용이며 실제 재구성 결과나 뷰어 화면이 아니다.
 */
export function HomePage() {
  const animate = !useReducedMotion()

  return (
    <main>
      <section className="overflow-hidden px-6 py-14 sm:py-20 lg:py-24">
        <div className="mx-auto grid max-w-[1180px] items-center gap-10 lg:grid-cols-[1fr_1.1fr]">
          <div className="text-center lg:text-left">
            <p className="text-tagline text-muted-foreground">bangpick</p>
            <h1 className="mt-3 text-title sm:text-display lg:text-hero">
              방에 들어가 보듯,<br />매물을 미리 둘러보세요
            </h1>
            <p className="mx-auto mt-5 max-w-xl text-body text-muted-foreground sm:text-lead lg:mx-0">
              촬영 영상으로 만든 3D 장면에서 방의 구조와 분위기를 먼저 확인합니다.
            </p>
            <div className="mt-8 flex flex-wrap items-center justify-center gap-3 lg:justify-start">
              <Link className={buttonVariants()} to="/map">지도에서 매물 보기</Link>
              <a className={buttonVariants({ variant: 'outline' })} href="#how">어떻게 만드나요</a>
            </div>
          </div>
          <div className="mx-auto w-full max-w-[560px]">
            <SplatRoom animate={animate} />
          </div>
        </div>
      </section>

      <section id="how" aria-labelledby="how-title" className="dark scroll-mt-nav bg-card px-6 py-16 text-card-foreground sm:py-24">
        <div className="mx-auto max-w-[1180px]">
          <h2 id="how-title" className="text-center text-title sm:text-display">영상 한 편이 둘러볼 수 있는 방이 됩니다</h2>
          <ol className="mt-14 grid gap-12 sm:grid-cols-3 sm:gap-8">
            {steps.map(({ title, body, Art }, index) => (
              <li key={title}>
                <div className="rounded-lg bg-secondary px-6 py-5">
                  <Art animate={animate} />
                </div>
                <p className="mt-6 text-caption text-muted-foreground">{index + 1}단계</p>
                <h3 className="mt-1 text-tagline">{title}</h3>
                <p className="mt-2 text-body text-muted-foreground">{body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section aria-labelledby="try-title" className="bg-secondary px-6 py-16 sm:py-24">
        <div className="mx-auto grid max-w-[1180px] items-center gap-10 lg:grid-cols-[1.1fr_1fr]">
          <figure>
            <RoomTurntable animate={animate} />
            <figcaption className="mt-3 text-center text-fine text-muted-foreground">
              끌거나 ← → 키로 돌려 보세요 · 설명용 예시 그림입니다
            </figcaption>
          </figure>
          <div className="text-center lg:text-left">
            <h2 id="try-title" className="text-title sm:text-display">사진으로는 알기 어려운<br />방의 구조까지</h2>
            <p className="mx-auto mt-5 max-w-xl text-body text-muted-foreground lg:mx-0">
              창문이 어느 쪽인지, 문에서 침대까지 어떻게 놓였는지. 여러 방향에서 돌려 보며 방의 배치를 먼저 확인합니다.
              실제 투어는 촬영한 방으로 만든 3D 장면을 엽니다.
            </p>
          </div>
        </div>
      </section>

      <section aria-labelledby="notes-title" className="px-6 py-16 sm:py-24">
        <div className="mx-auto max-w-[1180px]">
          <h2 id="notes-title" className="text-center text-title sm:text-display">미리 알아 두세요</h2>
          <ul className="mt-12 grid gap-4 sm:grid-cols-3">
            {notes.map(note => (
              <li key={note.title} className="rounded-lg border p-6">
                <h3 className="text-body font-semibold">{note.title}</h3>
                <p className="mt-2 text-caption text-muted-foreground">{note.body}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section aria-label="시작하기" className="dark bg-background px-6 py-16 text-foreground sm:py-20">
        <div className="mx-auto grid max-w-[1180px] gap-10 text-center sm:grid-cols-2">
          <div>
            <h2 className="text-tagline">방을 찾고 있다면</h2>
            <p className="mt-2 text-body text-muted-foreground">공개된 매물을 지도에서 고르고 3D로 둘러보세요.</p>
            <Link className={`${buttonVariants()} mt-6`} to="/map">지도에서 매물 보기</Link>
          </div>
          <div>
            <h2 className="text-tagline">방을 내놓는다면</h2>
            <p className="mt-2 text-body text-muted-foreground">방 영상을 올리면 둘러볼 수 있는 3D 장면을 만듭니다.</p>
            <Link className={`${buttonVariants({ variant: 'outline' })} mt-6`} to="/my/listings">매물 등록하기</Link>
          </div>
        </div>
      </section>

      <footer className="bg-secondary px-6 py-10">
        <p className="mx-auto max-w-[1180px] text-fine text-muted-foreground">
          bangpick · 3D Gaussian Splatting 기반 가상 부동산 투어 프로젝트
        </p>
      </footer>
    </main>
  )
}
