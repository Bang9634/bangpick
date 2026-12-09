package io.bangpick.backend.listing;

import java.time.Instant;
import java.util.UUID;

/** 작업 하나의 결과를 검수 대상으로 묶은 투어 버전. 결과 파일은 작업의 결과 키를 그대로 쓴다. */
record ListingTour(UUID id, UUID listingId, UUID jobId, ReviewStatus reviewStatus, UUID reviewedBy,
                   Instant reviewedAt, Instant approvedAt, Instant createdAt) {
    enum ReviewStatus { PENDING, APPROVED, REJECTED }
}
