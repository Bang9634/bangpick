package io.bangpick.backend.listing;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/**
 * 매물 행. 상세 주소(address·addressDetail), 건물명, 정확한 좌표는 소유자 응답에만 내보낸다.
 * 방문자에게 보여도 되는 거래 조건과 상세 항목은 {@link Details}에 모은다.
 */
record Listing(UUID id, UUID ownerId, Status status, String title, String description, String address,
               String addressDetail, String buildingName, String regionName, BigDecimal latitude,
               BigDecimal longitude, BigDecimal approxLatitude, BigDecimal approxLongitude, Details details,
               UUID publishedTourId, Hidden hidden, Instant createdAt, Instant updatedAt) {
    /**
     * 관리자 숨김 기록. HIDDEN 상태에서만 있고 다른 상태에서는 null이다.
     * V11 이전에 숨긴 매물은 HIDDEN이어도 null일 수 있다. 숨긴 관리자 ID는 등록자에게 보내지 않는다.
     */
    record Hidden(String reason, UUID by, Instant at) {}

    /** DELETED는 등록자가 지운 매물이며 모든 매물 API에서 없는 것으로 다룬다. */
    enum Status { DRAFT, PUBLISHED, HIDDEN, DELETED }
    enum PropertyType { APARTMENT, VILLA, HOUSE, OFFICETEL }
    enum TransactionType { SALE, JEONSE, MONTHLY, SHORT_TERM }
    enum RoomStructure { OPEN_ONE_ROOM, SEPARATED_ONE_ROOM, DUPLEX, TWO_ROOM, THREE_PLUS_ROOM }
    enum Direction { N, NE, E, SE, S, SW, W, NW }
    enum DirectionBasis { MAIN_ROOM, LIVING_ROOM, ENTRANCE }
    enum HeatingType { INDIVIDUAL, CENTRAL, DISTRICT }
    enum MoveInType { IMMEDIATE, NEGOTIABLE, DATE }

    /** 옵션 코드(결정 0011). 코드를 추가할 때 DB 제약은 바꾸지 않고 이 목록과 계약만 고친다. */
    static final List<String> OPTION_CODES = List.of("REFRIGERATOR", "WASHER", "AIR_CONDITIONER", "BED", "WARDROBE",
            "DESK", "TV", "INDUCTION", "GAS_RANGE", "MICROWAVE", "ELEVATOR", "CCTV", "DOOR_SECURITY", "INTERPHONE",
            "INTERNET", "VERANDA", "PARKING_LOT");
    static final List<String> FEE_ITEM_CODES = List.of("WATER", "ELECTRICITY", "GAS", "INTERNET", "TV", "CLEANING",
            "HEATING");

    /**
     * 방문자에게도 보이는 거래 조건과 상세 항목. null은 미확인이며 0과 false는 실제 값이다.
     * options·maintenanceIncluded는 정렬된 코드 목록이고 비어 있으면 선택한 항목이 없다는 뜻이다.
     */
    record Details(PropertyType propertyType, TransactionType transactionType, RoomStructure roomStructure,
                   Long salePriceWon, Long depositWon, Long monthlyRentWon, Long maintenanceFeeWon,
                   List<String> maintenanceIncluded, BigDecimal areaM2, BigDecimal supplyAreaM2, Integer floor,
                   Integer totalFloors, Integer roomCount, Integer bathroomCount, Direction direction,
                   DirectionBasis directionBasis, LocalDate approvalDate, Boolean parkingAvailable,
                   HeatingType heatingType, MoveInType moveInType, LocalDate moveInDate, Integer minContractMonths,
                   Boolean petsAllowed, Boolean moveInRegistration, Boolean jeonseLoanAvailable,
                   List<String> options) {
        static final Details EMPTY = new Details(null, null, null, null, null, null, null, List.of(), null, null,
                null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, List.of());

        /** 거래 유형별 가격이 있는지. 매매는 매매가, 전세는 보증금, 월세·단기임대는 보증금과 월세(0 초과). */
        boolean hasPrice() {
            if (transactionType == null) return false;
            return switch (transactionType) {
                case SALE -> positive(salePriceWon);
                case JEONSE -> positive(depositWon);
                case MONTHLY, SHORT_TERM -> depositWon != null && positive(monthlyRentWon);
            };
        }

        /** 방문자에게는 거래 유형에 맞는 가격만 보인다. 나머지 저장값은 등록자 응답에만 남는다. */
        Long publicSalePrice() { return transactionType == TransactionType.SALE ? salePriceWon : null; }
        Long publicDeposit() { return transactionType != null && transactionType != TransactionType.SALE ? depositWon : null; }
        Long publicMonthlyRent() {
            return transactionType == TransactionType.MONTHLY || transactionType == TransactionType.SHORT_TERM
                    ? monthlyRentWon : null;
        }

        private static boolean positive(Long won) { return won != null && won > 0; }
    }

    /** 공개에 필요한 매물 정보가 모두 있는지. 투어 버전 조건은 따로 확인한다. */
    boolean hasPublicationFields() {
        return title != null && !title.isBlank() && address != null && regionName != null
                && latitude != null && longitude != null && details.hasPrice();
    }

    /** 상태를 바꾼다. 숨김 기록은 지우므로 숨길 때는 {@link #hiddenBy}를 쓴다. */
    Listing withState(Status status, UUID publishedTourId) {
        return new Listing(id, ownerId, status, title, description, address, addressDetail, buildingName, regionName,
                latitude, longitude, approxLatitude, approxLongitude, details, publishedTourId, null, createdAt,
                updatedAt);
    }

    Listing hiddenBy(Hidden record) {
        return new Listing(id, ownerId, Status.HIDDEN, title, description, address, addressDetail, buildingName,
                regionName, latitude, longitude, approxLatitude, approxLongitude, details, null, record, createdAt,
                updatedAt);
    }

    Listing withDetails(Details details) {
        return new Listing(id, ownerId, status, title, description, address, addressDetail, buildingName, regionName,
                latitude, longitude, approxLatitude, approxLongitude, details, publishedTourId, hidden, createdAt,
                updatedAt);
    }

    @Override public String toString() { return "Listing[id=" + id + ", status=" + status + "]"; }
}
