import type { JobStatus } from '@/media/api'
import { cn } from '@/lib/utils'
import type { ListingJob, ListingStatus, ReviewStatus } from './api'

type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger'

const tones: Record<Tone, string> = {
  neutral: 'bg-secondary text-muted-foreground',
  info: 'bg-primary/10 text-link',
  success: 'bg-success/10 text-success',
  warning: 'bg-warning/10 text-warning',
  danger: 'bg-destructive/10 text-destructive',
}

export function Badge({ tone, children }: { tone: Tone; children: string }) {
  return <span className={cn('inline-flex items-center rounded-full px-2.5 py-0.5 text-caption whitespace-nowrap', tones[tone])}>{children}</span>
}

const listingStatus: Record<ListingStatus, [string, Tone]> = {
  DRAFT: ['비공개', 'neutral'],
  PUBLISHED: ['공개 중', 'success'],
  HIDDEN: ['관리자가 숨김', 'warning'],
}

export function ListingStatusBadge({ status }: { status: ListingStatus }) {
  const [label, tone] = listingStatus[status]
  return <Badge tone={tone}>{label}</Badge>
}

const reviewStatus: Record<ReviewStatus, [string, Tone]> = {
  PENDING: ['확인 필요', 'warning'],
  APPROVED: ['승인함', 'success'],
  REJECTED: ['반려함', 'neutral'],
}

export function ReviewStatusBadge({ status }: { status: ReviewStatus }) {
  const [label, tone] = reviewStatus[status]
  return <Badge tone={tone}>{label}</Badge>
}

const jobStatus: Record<JobStatus, [string, Tone]> = {
  UPLOADING: ['저장 확인 전', 'neutral'],
  QUEUED: ['처리 대기', 'info'],
  PROCESSING: ['3D로 만드는 중', 'info'],
  RESULT_READY: ['3D 완성', 'success'],
  FAILED: ['실패', 'danger'],
}

export function JobStatusBadge({ job }: { job: Pick<ListingJob, 'status' | 'errorCode'> }) {
  // 실패 후 재시도를 기다리는 작업은 일반 대기와 구분한다.
  if (job.status === 'QUEUED' && job.errorCode) return <Badge tone="warning">다시 시도 대기</Badge>
  const [label, tone] = jobStatus[job.status]
  return <Badge tone={tone}>{label}</Badge>
}
