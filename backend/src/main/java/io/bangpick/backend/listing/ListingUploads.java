package io.bangpick.backend.listing;

import io.bangpick.backend.media.ListingLink;
import java.util.UUID;

/** media 패키지가 정의한 연결 지점을 매물 규칙으로 구현한다. */
final class ListingUploads implements ListingLink {
    private final Listings listings;

    ListingUploads(Listings listings) {
        this.listings = listings;
    }

    @Override
    public void requireUploadTarget(UUID listingId, String ownerId) {
        listings.requireUploadTarget(listingId, ownerId);
    }

    @Override
    public void resultReady(UUID listingId, UUID jobId) {
        listings.createTour(listingId, jobId);
    }
}
