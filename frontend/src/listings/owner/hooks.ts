import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError } from '@/lib/api/client'
import type { JobStatus } from '@/media/api'
import { objectTransfer } from '@/media/api'
import {
  completePhoto, deleteListing, deletePhoto, getPhotos, reorderPhotos, startPhoto,
  createListing, getListingJobs, getListingTours, getMyListing, getMyListings, publishListing, reviewTour,
  unpublishListing, updateListing, type EditableListing, type OwnerListing,
} from './api'

export const ownerKeys = {
  mine: ['owner-listings'] as const,
  listing: (listingId: string) => ['owner-listing', listingId] as const,
  jobs: (listingId: string) => ['owner-listing', listingId, 'jobs'] as const,
  tours: (listingId: string) => ['owner-listing', listingId, 'tours'] as const,
  photos: (listingId: string) => ['owner-listing', listingId, 'photos'] as const,
}

const activeStatuses: ReadonlySet<JobStatus> = new Set(['QUEUED', 'PROCESSING'])
const pollingMs = 5_000

/** 4xx는 다시 보내도 같으므로 자동 재조회하지 않는다. */
const permanent = (error: Error | null) => error instanceof ApiError && error.status < 500

export function useMyListings() {
  return useQuery({ queryKey: ownerKeys.mine, queryFn: ({ signal }) => getMyListings(signal) })
}

export function useMyListing(listingId: string) {
  return useQuery({
    queryKey: ownerKeys.listing(listingId),
    queryFn: ({ signal }) => getMyListing(listingId, signal),
    retry: (count, error) => !permanent(error) && count < 2,
  })
}

/** 대기·처리 중인 작업이 있으면 주기적으로 다시 조회하고, 그동안 투어 목록도 함께 갱신한다. */
export function useListingJobs(listingId: string) {
  const queryClient = useQueryClient()
  return useQuery({
    queryKey: ownerKeys.jobs(listingId),
    queryFn: async ({ signal }) => {
      const jobs = await getListingJobs(listingId, signal)
      // 작업이 RESULT_READY가 되는 순간 투어 버전이 생기므로 투어 목록도 다시 읽는다.
      void queryClient.invalidateQueries({ queryKey: ownerKeys.tours(listingId) })
      return jobs
    },
    refetchInterval: query => {
      const { data, error } = query.state
      if (permanent(error)) return false
      return data?.some(job => activeStatuses.has(job.status)) ? pollingMs : false
    },
  })
}

export function useListingTours(listingId: string) {
  return useQuery({
    queryKey: ownerKeys.tours(listingId),
    queryFn: ({ signal }) => getListingTours(listingId, signal),
  })
}

export function useCreateListing() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: createListing,
    onSuccess: listing => {
      queryClient.setQueryData(ownerKeys.listing(listing.listingId), listing)
      void queryClient.invalidateQueries({ queryKey: ownerKeys.mine })
    },
  })
}

/** 매물 응답을 받는 변경 뒤에는 캐시를 바로 바꾸고, 목록과 방문자 화면 캐시는 다시 읽게 한다. */
function useListingResult(listingId: string) {
  const queryClient = useQueryClient()
  return (listing: OwnerListing) => {
    queryClient.setQueryData(ownerKeys.listing(listingId), listing)
    void queryClient.invalidateQueries({ queryKey: ownerKeys.mine })
    void queryClient.invalidateQueries({ queryKey: ownerKeys.tours(listingId) })
    void queryClient.invalidateQueries({ queryKey: ['public-listings'] })
    void queryClient.invalidateQueries({ queryKey: ['public-listing', listingId] })
    // 관리자가 자기 매물을 공개·수정하면 관리자 목록도 바뀐다.
    void queryClient.invalidateQueries({ queryKey: ['admin-listings'] })
  }
}

export function useUpdateListing(listingId: string) {
  const onSuccess = useListingResult(listingId)
  return useMutation({ mutationFn: (changes: Partial<EditableListing>) => updateListing(listingId, changes), onSuccess })
}

export function usePublishListing(listingId: string) {
  const onSuccess = useListingResult(listingId)
  return useMutation({ mutationFn: (tourId: string) => publishListing(listingId, tourId), onSuccess })
}

export function useUnpublishListing(listingId: string) {
  const onSuccess = useListingResult(listingId)
  return useMutation({ mutationFn: () => unpublishListing(listingId), onSuccess })
}

export function useReviewTour(listingId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ tourId, decision }: { tourId: string; decision: 'approve' | 'reject' }) =>
      reviewTour(listingId, tourId, decision),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ownerKeys.tours(listingId) }),
  })
}

export function useDeleteListing(listingId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => deleteListing(listingId),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: ownerKeys.listing(listingId) })
      void queryClient.invalidateQueries({ queryKey: ownerKeys.mine })
    },
  })
}

/** 사진 읽기 URL은 5분이면 만료되므로 4분이 지나면 다시 받는다. 권한 없음·스토리지 꺼짐 같은 오류면 멈춘다. */
export function usePhotos(listingId: string) {
  return useQuery({
    queryKey: ownerKeys.photos(listingId),
    queryFn: ({ signal }) => getPhotos(listingId, signal),
    staleTime: 4 * 60_000,
    refetchInterval: query => (permanent(query.state.error) || isUnavailable(query.state.error) ? false : 4 * 60_000),
  })
}

const isUnavailable = (error: Error | null) => error instanceof ApiError && error.status === 503

/** 사진이 바뀌면 등록자 목록과, 공개 중일 수 있는 방문자 상세 캐시를 다시 읽게 한다. */
function usePhotoChanged(listingId: string) {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({ queryKey: ownerKeys.photos(listingId) })
    void queryClient.invalidateQueries({ queryKey: ['public-listing', listingId] })
  }
}

/** 사진 한 장을 올린다: 시작 → OCI에 직접 PUT → 완료. 줄이기는 호출하는 쪽에서 끝낸 뒤 넘긴다. */
export function useUploadPhoto(listingId: string) {
  const changed = usePhotoChanged(listingId)
  return useMutation({
    mutationFn: async ({ blob, contentType, signal }: { blob: Blob; contentType: string; signal?: AbortSignal }) => {
      const started = await startPhoto(listingId, contentType, blob.size, signal)
      await objectTransfer(started.transfer, 'PUT', blob, signal)
      return completePhoto(listingId, started.photoId, signal)
    },
    onSettled: changed,
  })
}

export function useCompletePhoto(listingId: string) {
  const changed = usePhotoChanged(listingId)
  return useMutation({
    mutationFn: (photoId: string) => completePhoto(listingId, photoId),
    onSettled: changed,
  })
}

export function useReorderPhotos(listingId: string) {
  const changed = usePhotoChanged(listingId)
  return useMutation({
    mutationFn: (photoIds: string[]) => reorderPhotos(listingId, photoIds),
    onSettled: changed,
  })
}

export function useDeletePhoto(listingId: string) {
  const changed = usePhotoChanged(listingId)
  return useMutation({
    mutationFn: (photoId: string) => deletePhoto(listingId, photoId),
    onSettled: changed,
  })
}
