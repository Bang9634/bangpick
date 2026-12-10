package io.bangpick.backend.listing;

import java.time.Instant;
import java.util.UUID;

/** 매물 사진 행. 쓰기 권한 ID와 저장 키는 응답·로그에 넣지 않는다. */
record ListingPhoto(UUID id, UUID listingId, String objectKey, String contentType, long sizeBytes, Status status,
                    Integer position, String uploadGrantId, Instant createdAt) {
    enum Status { UPLOADING, READY }

    @Override public String toString() { return "ListingPhoto[id=" + id + ", status=" + status + "]"; }
}
