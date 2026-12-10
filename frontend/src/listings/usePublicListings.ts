import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ApiError } from '@/lib/api/client'
import { getPublicListing, getPublicListings } from './api'

/** 지도를 옮기는 동안 이전 마커를 유지해 깜빡이지 않게 한다. */
export function usePublicListings(bbox: string | null) {
  return useQuery({
    queryKey: ['public-listings', bbox],
    queryFn: ({ signal }) => getPublicListings(bbox!, signal),
    enabled: bbox !== null,
    placeholderData: keepPreviousData,
  })
}

/** 사진 URL은 5분이면 만료되므로 사진이 있으면 4분마다 다시 받는다. 공개가 끝나는 등 4xx면 멈춘다. */
export function usePublicListing(listingId: string | null) {
  return useQuery({
    queryKey: ['public-listing', listingId],
    queryFn: ({ signal }) => getPublicListing(listingId!, signal),
    enabled: listingId !== null,
    refetchInterval: query => {
      const { data, error } = query.state
      if (error instanceof ApiError && error.status < 500) return false
      return data && data.photos.length > 0 ? 4 * 60_000 : false
    },
  })
}
