import { ChevronLeft, ChevronRight, ImagePlus, Star, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { Button } from '@/components/ui/button'
import { MAX_PHOTOS, type OwnerListing, type OwnerPhoto } from './api'
import { useCompletePhoto, useDeletePhoto, usePhotos, useReorderPhotos, useUploadPhoto } from './hooks'
import { preparePhoto } from './photoImage'

/**
 * 매물 사진(최대 10장). 첫 번째 사진이 대표 사진이다. 브라우저가 줄여 다시 인코딩한 뒤 올리므로
 * 촬영 위치 같은 사진 정보는 남지 않는다.
 */
export function PhotosSection({ listing }: { listing: OwnerListing }) {
  const { listingId } = listing
  const { data: photos = [], error } = usePhotos(listingId)
  const upload = useUploadPhoto(listingId)
  const reorder = useReorderPhotos(listingId)
  const remove = useDeletePhoto(listingId)
  const complete = useCompletePhoto(listingId)
  const inputRef = useRef<HTMLInputElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const [progress, setProgress] = useState<string | null>(null)
  const [failures, setFailures] = useState<string[]>([])
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  useEffect(() => () => abortRef.current?.abort(), [])

  const locked = listing.status === 'HIDDEN'
  const ready = photos.filter(photo => photo.status === 'READY')
  const pending = photos.filter(photo => photo.status === 'UPLOADING')
  const remaining = MAX_PHOTOS - photos.length
  const busy = progress !== null || reorder.isPending || remove.isPending || complete.isPending

  /** 여러 장을 고르면 한 장씩 차례로 줄여 올린다. 남은 자리보다 많으면 앞에서부터 올린다. */
  const choose = async (event: ChangeEvent<HTMLInputElement>) => {
    const chosen = Array.from(event.target.files ?? [])
    const files = chosen.slice(0, Math.max(0, remaining))
    event.target.value = ''
    const skipped = chosen.length - files.length
    if (files.length === 0) return
    abortRef.current = new AbortController()
    const failed: string[] = []
    for (const [index, file] of files.entries()) {
      setProgress(`${files.length}장 중 ${index + 1}번째 사진을 올리는 중…`)
      try {
        const prepared = await preparePhoto(file)
        await upload.mutateAsync({ ...prepared, signal: abortRef.current.signal })
      } catch (failure) {
        if (abortRef.current.signal.aborted) break
        failed.push(`${file.name}: ${failure instanceof Error ? failure.message : '올리지 못했습니다.'}`)
      }
    }
    if (skipped > 0) failed.push(`남은 자리가 ${remaining}장이라 ${skipped}장은 올리지 않았습니다.`)
    setFailures(failed)
    setProgress(null)
  }

  const move = (photoId: string, offset: number) => {
    const ids = ready.map(photo => photo.photoId)
    const from = ids.indexOf(photoId)
    const to = from + offset
    if (from < 0 || to < 0 || to >= ids.length) return
    ids.splice(to, 0, ...ids.splice(from, 1))
    reorder.mutate(ids)
  }

  const actionError = reorder.error ?? remove.error ?? complete.error

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <input ref={inputRef} type="file" accept="image/*" multiple hidden onChange={event => void choose(event)} />
        <Button variant="secondary" size="sm" disabled={locked || busy || remaining <= 0} onClick={() => inputRef.current?.click()}>
          <ImagePlus aria-hidden />사진 추가
        </Button>
        <p className="text-caption text-muted-foreground">
          {photos.length}/{MAX_PHOTOS}장 · 첫 번째 사진이 대표 사진입니다. 올릴 때 크기를 줄이고 촬영 위치 정보를 지웁니다.
        </p>
      </div>

      <div aria-live="polite" className="space-y-1 text-caption">
        {progress && <p className="text-muted-foreground">{progress}</p>}
        {failures.map(message => <p key={message} className="text-destructive">{message}</p>)}
        {error && <p className="text-destructive">{error.message}</p>}
        {actionError && <p className="text-destructive">{actionError.message}</p>}
      </div>

      {ready.length > 0 && (
        <ol className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4" aria-label="매물 사진 순서">
          {ready.map((photo, index) => (
            <PhotoTile key={photo.photoId} photo={photo} index={index} total={ready.length} locked={locked || busy}
              onMove={offset => move(photo.photoId, offset)}
              onCover={() => move(photo.photoId, -index)}
              confirming={confirmDelete === photo.photoId}
              onDelete={() => setConfirmDelete(photo.photoId)}
              onCancel={() => setConfirmDelete(null)}
              onConfirm={() => remove.mutate(photo.photoId, { onSettled: () => setConfirmDelete(null) })} />
          ))}
        </ol>
      )}
      {ready.length === 0 && pending.length === 0 && !progress && (
        <p className="rounded-lg bg-secondary px-5 py-8 text-center text-caption text-muted-foreground">
          아직 사진이 없습니다. 방문자가 지도에서 매물을 고를 때 사진을 먼저 봅니다.
        </p>
      )}

      {pending.length > 0 && !progress && (
        <ul className="space-y-2" aria-label="저장을 확인하지 못한 사진">
          {pending.map(photo => (
            <li key={photo.photoId} className="flex flex-wrap items-center gap-2 rounded-sm bg-warning/10 px-3 py-2 text-caption">
              <span className="text-warning">저장을 확인하지 못한 사진이 있습니다.</span>
              <Button size="sm" variant="ghost" disabled={complete.isPending} onClick={() => complete.mutate(photo.photoId)}>다시 확인</Button>
              <Button size="sm" variant="ghost" className="text-destructive" disabled={locked || remove.isPending}
                onClick={() => remove.mutate(photo.photoId)}>지우기</Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

type TileProps = {
  photo: OwnerPhoto
  index: number
  total: number
  locked: boolean
  confirming: boolean
  onMove: (offset: number) => void
  onCover: () => void
  onDelete: () => void
  onCancel: () => void
  onConfirm: () => void
}

function PhotoTile({ photo, index, total, locked, confirming, onMove, onCover, onDelete, onCancel, onConfirm }: TileProps) {
  const label = `${index + 1}번째 사진${index === 0 ? '(대표)' : ''}`
  return (
    <li className="overflow-hidden rounded-lg border bg-secondary">
      <div className="relative aspect-[4/3]">
        {photo.transfer && (
          // 임시 URL은 다른 곳으로 넘기지 않도록 referrer를 보내지 않는다.
          <img src={photo.transfer.url} alt={label} referrerPolicy="no-referrer" loading="lazy"
            className="size-full object-cover" />
        )}
        {index === 0 && (
          <span className="absolute top-2 left-2 rounded-full bg-black/70 px-2 py-0.5 text-fine text-white">대표</span>
        )}
      </div>
      {confirming ? (
        <div className="flex flex-wrap items-center gap-1 p-2 text-caption">
          <span className="mr-auto">지울까요?</span>
          <Button size="sm" variant="destructive" disabled={locked} onClick={onConfirm}>지우기</Button>
          <Button size="sm" variant="ghost" onClick={onCancel}>취소</Button>
        </div>
      ) : (
        <div className="flex items-center gap-1 p-2">
          <Button size="icon-sm" variant="ghost" aria-label={`${label}을 앞으로`} disabled={locked || index === 0} onClick={() => onMove(-1)}>
            <ChevronLeft aria-hidden />
          </Button>
          <Button size="icon-sm" variant="ghost" aria-label={`${label}을 뒤로`} disabled={locked || index === total - 1} onClick={() => onMove(1)}>
            <ChevronRight aria-hidden />
          </Button>
          <Button size="icon-sm" variant="ghost" aria-label={`${label}을 대표로`} disabled={locked || index === 0} onClick={onCover}>
            <Star aria-hidden />
          </Button>
          <Button size="icon-sm" variant="ghost" className="ml-auto text-destructive" aria-label={`${label} 지우기`}
            disabled={locked} onClick={onDelete}>
            <Trash2 aria-hidden />
          </Button>
        </div>
      )}
    </li>
  )
}
