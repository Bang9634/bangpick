import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useState, type KeyboardEvent } from 'react'
import { cn } from '@/lib/utils'
import type { PublicPhoto } from './api'

/** 매물 사진 보기. 첫 장이 대표 사진이다. 좌우 버튼·방향키·썸네일로 넘긴다. */
export function PhotoGallery({ photos, title }: { photos: PublicPhoto[]; title: string }) {
  const [index, setIndex] = useState(0)
  if (photos.length === 0) return null
  const current = Math.min(index, photos.length - 1)
  const go = (next: number) => setIndex((next + photos.length) % photos.length)
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'ArrowLeft') { event.preventDefault(); go(current - 1) }
    if (event.key === 'ArrowRight') { event.preventDefault(); go(current + 1) }
  }
  const chip = 'absolute top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-full bg-chip/64 text-ink backdrop-blur transition-colors hover:bg-chip/80'

  return (
    <section aria-label={`${title} 사진`} aria-roledescription="사진 넘기기" tabIndex={0} onKeyDown={onKey}
      className="space-y-2 rounded-lg outline-offset-2">
      <div className="relative aspect-[4/3] overflow-hidden rounded-lg bg-secondary">
        {/* 임시 URL이 다른 곳으로 넘어가지 않도록 referrer를 보내지 않는다. */}
        <img key={photos[current].photoId} src={photos[current].transfer.url} referrerPolicy="no-referrer"
          alt={`${title} 사진 ${current + 1}/${photos.length}`} className="size-full object-cover" />
        {photos.length > 1 && (
          <>
            <button type="button" aria-label="이전 사진" className={cn(chip, 'left-2')} onClick={() => go(current - 1)}>
              <ChevronLeft aria-hidden className="size-5" />
            </button>
            <button type="button" aria-label="다음 사진" className={cn(chip, 'right-2')} onClick={() => go(current + 1)}>
              <ChevronRight aria-hidden className="size-5" />
            </button>
            <span className="absolute right-2 bottom-2 rounded-full bg-black/60 px-2 py-0.5 text-fine text-white" aria-hidden>
              {current + 1} / {photos.length}
            </span>
          </>
        )}
      </div>
      {photos.length > 1 && (
        <ul className="flex gap-2 overflow-x-auto pb-1" aria-label="사진 목록">
          {photos.map((photo, i) => (
            <li key={photo.photoId} className="shrink-0">
              <button type="button" aria-label={`${i + 1}번째 사진 보기`} aria-current={i === current}
                onClick={() => setIndex(i)}
                className={cn('block h-12 w-16 overflow-hidden rounded-sm border-2',
                  i === current ? 'border-primary' : 'border-transparent opacity-70 hover:opacity-100')}>
                <img src={photo.transfer.url} referrerPolicy="no-referrer" alt="" loading="lazy" className="size-full object-cover" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
