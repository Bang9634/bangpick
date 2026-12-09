package io.bangpick.backend.listing;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.UUID;

/** 매물 행. 상세 주소와 정확한 좌표는 소유자 응답에만 내보낸다. */
record Listing(UUID id, UUID ownerId, Status status, String title, String description, String address,
               String regionName, BigDecimal latitude, BigDecimal longitude,
               BigDecimal approxLatitude, BigDecimal approxLongitude,
               Long depositWon, Long monthlyRentWon, BigDecimal areaM2, RoomType roomType,
               UUID publishedTourId, Instant createdAt, Instant updatedAt) {
    enum Status { DRAFT, PUBLISHED, HIDDEN }
    enum RoomType { ONE_ROOM, TWO_ROOM, OFFICETEL, OTHER }

    /** 공개에 필요한 매물 정보가 모두 있는지. 투어 버전 조건은 따로 확인한다. */
    boolean hasPublicationFields() {
        return title != null && !title.isBlank() && address != null && regionName != null
                && latitude != null && longitude != null && depositWon != null && monthlyRentWon != null;
    }

    @Override public String toString() { return "Listing[id=" + id + ", status=" + status + "]"; }
}
