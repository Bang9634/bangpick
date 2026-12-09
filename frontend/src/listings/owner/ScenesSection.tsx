import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Upload } from 'lucide-react'
import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { Button } from '@/components/ui/button'
import {
  confirmVideoUpload, MAX_SOURCE_BYTES, previewFiles, requestResultPreview, uploadSourceVideo, type SceneFiles,
} from '@/media/api'
import { TourOverlay } from '../TourOverlay'
import type { ListingJob, OwnerListing, Tour } from './api'
import { ownerKeys, useListingJobs, useListingTours, usePublishListing, useReviewTour } from './hooks'
import { formatDateTime, jobErrorMessages } from './labels'
import { JobStatusBadge, ReviewStatusBadge } from './status'

/** 방 영상 올리기와, 영상마다 만들어진 3D 결과(투어 버전)의 확인·승인·공개. */
export function ScenesSection({ listing }: { listing: OwnerListing }) {
  const jobs = useListingJobs(listing.listingId)
  const tours = useListingTours(listing.listingId)
  const tourByJob = new Map((tours.data ?? []).map(tour => [tour.jobId, tour]))
  const locked = listing.status === 'HIDDEN'

  return (
    <div className="space-y-6">
      <VideoUpload listingId={listing.listingId} disabled={locked} />
      {jobs.error && <p role="alert" className="text-caption text-destructive">{jobs.error.message}</p>}
      {tours.error && <p role="alert" className="text-caption text-destructive">{tours.error.message}</p>}
      {jobs.data && jobs.data.length > 0 && (
        <ul className="divide-y rounded-lg border" aria-label="올린 영상과 3D 결과">
          {jobs.data.map((job, index) => (
            <JobRow key={job.jobId} job={job} tour={tourByJob.get(job.jobId)} listing={listing}
              order={jobs.data.length - index} locked={locked} />
          ))}
        </ul>
      )}
    </div>
  )
}

function VideoUpload({ listingId, disabled }: { listingId: string; disabled: boolean }) {
  const queryClient = useQueryClient()
  const inputRef = useRef<HTMLInputElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [pendingJob, setPendingJob] = useState<string | null>(null)
  useEffect(() => () => abortRef.current?.abort(), [])

  const refreshJobs = () => queryClient.invalidateQueries({ queryKey: ownerKeys.jobs(listingId) })
  const upload = useMutation({
    mutationFn: async (selected: File) => {
      abortRef.current = new AbortController()
      const jobId = await uploadSourceVideo(null, selected, abortRef.current.signal, listingId)
      // 파일은 올렸지만 저장 확인이 실패하면, 영상을 다시 보내지 않고 확인만 다시 시도할 수 있게 남겨 둔다.
      setPendingJob(jobId)
      await confirmVideoUpload(null, jobId, abortRef.current.signal)
      setPendingJob(null)
    },
    onSuccess: () => { setFile(null); if (inputRef.current) inputRef.current.value = '' },
    onSettled: refreshJobs,
  })
  const confirm = useMutation({
    mutationFn: (jobId: string) => confirmVideoUpload(null, jobId),
    onSuccess: () => { setPendingJob(null); setFile(null); if (inputRef.current) inputRef.current.value = '' },
    onSettled: refreshJobs,
  })

  const choose = (event: ChangeEvent<HTMLInputElement>) => {
    upload.reset()
    setPendingJob(null)
    setFile(event.target.files?.[0] ?? null)
  }
  const tooLarge = file !== null && file.size > MAX_SOURCE_BYTES
  const busy = upload.isPending || confirm.isPending

  return (
    <div className="rounded-lg bg-secondary p-5">
      <p className="text-body font-semibold">방 영상 올리기</p>
      <p className="mt-1 text-caption text-muted-foreground">
        방 안을 천천히 한 바퀴 걸으며, 장면이 서로 겹치게 찍어 주세요. MP4·MOV·WebM, 최대 512MB.
        올린 뒤 3D로 만드는 데 시간이 걸리며, 이 화면은 상태를 자동으로 새로 고칩니다.
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <input ref={inputRef} type="file" accept="video/mp4,video/quicktime,video/webm" disabled={disabled || busy}
          aria-label="방 영상 파일" onChange={choose}
          className="max-w-full text-caption file:mr-3 file:h-8 file:rounded-sm file:border-0 file:bg-background file:px-3.5 file:text-caption file:text-link" />
        <Button size="sm" disabled={disabled || !file || tooLarge || busy || pendingJob !== null}
          onClick={() => file && upload.mutate(file)}>
          <Upload aria-hidden />{upload.isPending ? '올리는 중…' : '올리기'}
        </Button>
      </div>
      <div aria-live="polite" className="mt-2 space-y-2 text-caption">
        {tooLarge && <p className="text-destructive">512MB보다 큰 영상은 올릴 수 없습니다.</p>}
        {upload.error && <p className="text-destructive">{upload.error.message}</p>}
        {confirm.error && <p className="text-destructive">{confirm.error.message}</p>}
        {pendingJob && !busy && (
          <p className="flex flex-wrap items-center gap-2">
            <span>영상은 올렸지만 저장 확인을 마치지 못했습니다.</span>
            <Button size="sm" variant="ghost" onClick={() => confirm.mutate(pendingJob)}>저장 확인 다시 시도</Button>
          </p>
        )}
      </div>
    </div>
  )
}

type RowProps = { job: ListingJob; tour: Tour | undefined; listing: OwnerListing; order: number; locked: boolean }

function JobRow({ job, tour, listing, order, locked }: RowProps) {
  const queryClient = useQueryClient()
  const review = useReviewTour(listing.listingId)
  const publish = usePublishListing(listing.listingId)
  const [confirmReject, setConfirmReject] = useState(false)
  const [preview, setPreview] = useState<SceneFiles | null>(null)
  const openPreview = useMutation({
    mutationFn: () => requestResultPreview(null, job.jobId),
    onSuccess: result => setPreview(previewFiles(result)),
  })
  const confirmUpload = useMutation({
    mutationFn: () => confirmVideoUpload(null, job.jobId),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ownerKeys.jobs(listing.listingId) }),
  })
  const closePreview = () => { setPreview(null); openPreview.reset() }
  const error = review.error ?? publish.error ?? openPreview.error ?? confirmUpload.error
  const published = tour?.published ?? false

  return (
    <li className="space-y-3 px-5 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-body font-semibold">영상 {order}</span>
        <JobStatusBadge job={job} />
        {tour && <ReviewStatusBadge status={tour.reviewStatus} />}
        {published && <span className="text-caption text-success">지금 공개 중인 결과</span>}
        <span className="ml-auto text-caption text-muted-foreground">{formatDateTime(job.createdAt)}</span>
      </div>

      {job.errorCode && <p className="text-caption text-muted-foreground">{jobErrorMessages[job.errorCode]}</p>}
      {job.status === 'UPLOADING' && (
        <div className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
          <span>파일 저장이 확인되지 않았습니다. 올리기가 중간에 끊겼다면 영상을 다시 올려 주세요.</span>
          <Button size="sm" variant="ghost" disabled={confirmUpload.isPending} onClick={() => confirmUpload.mutate()}>저장 확인</Button>
        </div>
      )}

      {job.status === 'RESULT_READY' && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" disabled={openPreview.isPending} onClick={() => openPreview.mutate()}>
            {openPreview.isPending ? '여는 중…' : '3D 결과 보기'}
          </Button>
          {tour?.reviewStatus === 'PENDING' && (
            <Button size="sm" variant="secondary" disabled={locked || review.isPending}
              onClick={() => review.mutate({ tourId: tour.tourId, decision: 'approve' })}>승인</Button>
          )}
          {tour?.reviewStatus === 'APPROVED' && !published && (
            <Button size="sm" disabled={locked || publish.isPending} onClick={() => publish.mutate(tour.tourId)}>
              {listing.status === 'PUBLISHED' ? '이 결과로 바꿔 공개' : '이 결과로 공개'}
            </Button>
          )}
          {tour && tour.reviewStatus !== 'REJECTED' && !published && !confirmReject && (
            <Button size="sm" variant="ghost" className="text-destructive" disabled={locked || review.isPending}
              onClick={() => setConfirmReject(true)}>반려</Button>
          )}
        </div>
      )}
      {!tour && job.status === 'RESULT_READY' && (
        <p className="text-caption text-muted-foreground">검수할 결과를 준비하는 중입니다.</p>
      )}

      {confirmReject && tour && (
        <div role="alertdialog" aria-label="반려 확인" className="flex flex-wrap items-center gap-2 rounded-sm bg-destructive/5 px-3 py-2 text-caption">
          <span>반려한 결과는 다시 승인할 수 없습니다. 새로 공개하려면 영상을 다시 올려야 합니다.</span>
          <Button size="sm" variant="destructive" disabled={review.isPending}
            onClick={() => review.mutate({ tourId: tour.tourId, decision: 'reject' }, { onSettled: () => setConfirmReject(false) })}>
            반려하기
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirmReject(false)}>취소</Button>
        </div>
      )}

      {error && <p role="alert" className="text-caption text-destructive">{error.message}</p>}
      {preview && <TourOverlay title={`${listing.title} · 영상 ${order} 결과`} files={preview} onClose={closePreview} />}
    </li>
  )
}
