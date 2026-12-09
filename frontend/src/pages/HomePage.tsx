import { Link } from 'react-router'
import { buttonVariants } from '@/components/ui/button'

const steps = [
  { title: '촬영', body: '등록자가 방 안을 천천히 걸으며 영상을 찍어 올립니다.' },
  { title: '재구성', body: 'GPU 서버가 영상에서 장면을 고르고 카메라 위치를 찾은 뒤, 3D Gaussian Splatting으로 방을 학습합니다.' },
  { title: '둘러보기', body: '등록자가 결과를 확인하고 공개하면, 방문자가 지도에서 매물을 골라 3D로 둘러봅니다.' },
]

const notes = [
  { title: '보이는 모습을 담습니다', body: '3D 장면은 촬영한 모습을 재현한 것으로, 실제 치수나 벽 위치를 보장하지 않습니다. 찍지 않은 곳은 비어 보일 수 있습니다.' },
  { title: '위치는 대략적으로', body: '지도에는 정확한 주소 대신 약 1km 범위의 근사 위치만 표시합니다.' },
  { title: '검수한 결과만 공개', body: '재구성 결과는 등록자가 확인하고 승인한 것만 방문자에게 보입니다.' },
]

/** 소개 화면. DESIGN.md의 밝은 면 → 어두운 면 → 밝은 면 → 바닥글 순서로 구역을 나눈다. */
export function HomePage() {
  return (
    <main>
      <section className="px-6 py-16 text-center sm:py-24 lg:py-32">
        <div className="mx-auto max-w-[980px]">
          <p className="text-tagline text-muted-foreground">bangpick</p>
          <h1 className="mt-3 text-title sm:text-display lg:text-hero">
            방에 들어가 보듯,<br />매물을 미리 둘러보세요
          </h1>
          <p className="mx-auto mt-5 max-w-2xl text-body text-muted-foreground sm:text-lead">
            촬영 영상으로 만든 3D 장면에서 방의 구조와 분위기를 먼저 확인합니다.
          </p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <Link className={buttonVariants()} to="/map">지도에서 매물 보기</Link>
            <a className={buttonVariants({ variant: 'outline' })} href="#how">어떻게 만드나요</a>
          </div>
        </div>
      </section>

      <section id="how" aria-labelledby="how-title" className="dark scroll-mt-nav bg-card px-6 py-16 text-card-foreground sm:py-20">
        <div className="mx-auto max-w-[980px]">
          <h2 id="how-title" className="text-center text-title sm:text-display">영상 한 편이 둘러볼 수 있는 방이 됩니다</h2>
          <ol className="mt-12 grid gap-10 sm:grid-cols-3 sm:gap-8">
            {steps.map((step, index) => (
              <li key={step.title}>
                <p className="text-caption text-muted-foreground">{index + 1}단계</p>
                <h3 className="mt-1 text-tagline">{step.title}</h3>
                <p className="mt-2 text-body text-muted-foreground">{step.body}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section aria-labelledby="notes-title" className="px-6 py-16 sm:py-20">
        <div className="mx-auto max-w-[980px]">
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

      <footer className="bg-secondary px-6 py-10">
        <p className="mx-auto max-w-[980px] text-fine text-muted-foreground">
          bangpick · 3D Gaussian Splatting 기반 가상 부동산 투어 프로젝트
        </p>
      </footer>
    </main>
  )
}
