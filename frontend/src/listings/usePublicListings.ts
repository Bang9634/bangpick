import { keepPreviousData, useQuery } from '@tanstack/react-query'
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

export function usePublicListing(listingId: string | null) {
  return useQuery({
    queryKey: ['public-listing', listingId],
    queryFn: ({ signal }) => getPublicListing(listingId!, signal),
    enabled: listingId !== null,
  })
}
