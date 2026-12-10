package io.bangpick.backend.listing;

import java.math.BigDecimal;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Map;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;

final class ListingRepository {
    private static final String SELECT_LISTING = """
            SELECT id, owner_id, status, title, description, address, address_detail, building_name, region_name,
                   latitude, longitude, approx_latitude, approx_longitude, property_type, transaction_type,
                   room_structure, sale_price_won, deposit_won, monthly_rent_won, maintenance_fee_won, area_m2,
                   supply_area_m2, floor_number, total_floors, room_count, bathroom_count, direction, direction_basis,
                   approval_date, parking_available, heating_type, move_in_type, move_in_date, min_contract_months,
                   pets_allowed, move_in_registration, jeonse_loan_available, published_tour_id, hidden_reason,
                   hidden_by, hidden_at, created_at, updated_at
            FROM listings
            """;
    private static final String SELECT_TOUR = """
            SELECT id, listing_id, job_id, review_status, reviewed_by, reviewed_at, approved_at, created_at
            FROM listing_tours
            """;

    record PublishedTour(UUID tourId, UUID jobId) {}
    private static final String OPTION = "OPTION", FEE_INCLUDED = "FEE_INCLUDED";

    private final JdbcTemplate jdbc;

    ListingRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    void insert(UUID id, UUID ownerId, String title, Instant now) {
        jdbc.update("""
                INSERT INTO listings (id, owner_id, status, title, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """, id.toString(), ownerId.toString(), Listing.Status.DRAFT.name(), title,
                now.getEpochSecond(), now.getEpochSecond());
    }

    Optional<Listing> findById(UUID id) {
        return withFeatures(jdbc.query(SELECT_LISTING + "WHERE id = ?", ListingRepository::readListing,
                id.toString())).stream().findFirst();
    }

    // 매물·투어 상태 변경은 매물 행을 먼저 잠근 뒤 투어 행을 잠근다. 순서를 지켜야 교착을 피한다.
    Optional<Listing> findByIdForUpdate(UUID id) {
        return withFeatures(jdbc.query(SELECT_LISTING + "WHERE id = ? FOR UPDATE", ListingRepository::readListing,
                id.toString())).stream().findFirst();
    }

    List<Listing> findByOwner(UUID ownerId) {
        return withFeatures(jdbc.query(SELECT_LISTING + "WHERE owner_id = ? AND status <> ? ORDER BY created_at DESC, id",
                ListingRepository::readListing, ownerId.toString(), Listing.Status.DELETED.name()));
    }

    /**
     * 근사 좌표만으로 거른다. 정확한 좌표로 거르면 범위를 좁혀 가며 실제 위치를 추적할 수 있다.
     * 지도 목록은 옵션·관리비 포함 항목을 쓰지 않으므로 읽지 않는다(빈 목록).
     */
    List<Listing> findPublishedInArea(BigDecimal minLat, BigDecimal maxLat, BigDecimal minLng, BigDecimal maxLng,
                                      int limit) {
        return jdbc.query(SELECT_LISTING + """
                WHERE status = ? AND approx_latitude BETWEEN ? AND ? AND approx_longitude BETWEEN ? AND ?
                ORDER BY id LIMIT ?
                """, ListingRepository::readListing, Listing.Status.PUBLISHED.name(),
                minLat, maxLat, minLng, maxLng, limit);
    }

    /**
     * 관리자 목록. 최근 수정 순으로 limit개까지 읽는다. 목록 화면은 옵션·관리비 포함 항목을 쓰지 않으므로
     * 읽지 않는다(빈 목록).
     */
    List<Listing> findByStatuses(List<Listing.Status> statuses, int limit) {
        String marks = String.join(", ", java.util.Collections.nCopies(statuses.size(), "?"));
        List<Object> args = new ArrayList<>(statuses.stream().map(Enum::name).toList());
        args.add(limit);
        return jdbc.query(SELECT_LISTING + "WHERE status IN (" + marks + ") ORDER BY updated_at DESC, id DESC LIMIT ?",
                ListingRepository::readListing, args.toArray());
    }

    Optional<PublishedTour> findPublishedTour(UUID listingId) {
        return jdbc.query("""
                SELECT t.id, t.job_id FROM listings l
                JOIN listing_tours t ON t.id = l.published_tour_id AND t.listing_id = l.id
                WHERE l.id = ? AND l.status = ? AND t.review_status = ?
                """, (rs, i) -> new PublishedTour(uuid(rs, "id"), uuid(rs, "job_id")), listingId.toString(),
                Listing.Status.PUBLISHED.name(), ListingTour.ReviewStatus.APPROVED.name()).stream().findFirst();
    }

    void update(Listing l, Instant now) {
        Listing.Details d = l.details();
        jdbc.update("""
                UPDATE listings SET status = ?, title = ?, description = ?, address = ?, address_detail = ?,
                    building_name = ?, region_name = ?, latitude = ?, longitude = ?, approx_latitude = ?,
                    approx_longitude = ?, property_type = ?, transaction_type = ?, room_structure = ?,
                    sale_price_won = ?, deposit_won = ?, monthly_rent_won = ?, maintenance_fee_won = ?, area_m2 = ?,
                    supply_area_m2 = ?, floor_number = ?, total_floors = ?, room_count = ?, bathroom_count = ?,
                    direction = ?, direction_basis = ?, approval_date = ?, parking_available = ?, heating_type = ?,
                    move_in_type = ?, move_in_date = ?, min_contract_months = ?, pets_allowed = ?,
                    move_in_registration = ?, jeonse_loan_available = ?, published_tour_id = ?, hidden_reason = ?,
                    hidden_by = ?, hidden_at = ?, updated_at = ?
                WHERE id = ?
                """, l.status().name(), l.title(), l.description(), l.address(), l.addressDetail(), l.buildingName(),
                l.regionName(), l.latitude(), l.longitude(), l.approxLatitude(), l.approxLongitude(),
                name(d.propertyType()), name(d.transactionType()), name(d.roomStructure()), d.salePriceWon(),
                d.depositWon(), d.monthlyRentWon(), d.maintenanceFeeWon(), d.areaM2(), d.supplyAreaM2(), d.floor(),
                d.totalFloors(), d.roomCount(), d.bathroomCount(), name(d.direction()), name(d.directionBasis()),
                d.approvalDate(), d.parkingAvailable(), name(d.heatingType()), name(d.moveInType()), d.moveInDate(),
                d.minContractMonths(), d.petsAllowed(), d.moveInRegistration(), d.jeonseLoanAvailable(),
                l.publishedTourId() == null ? null : l.publishedTourId().toString(),
                l.hidden() == null ? null : l.hidden().reason(),
                l.hidden() == null || l.hidden().by() == null ? null : l.hidden().by().toString(),
                l.hidden() == null ? null : seconds(l.hidden().at()), now.getEpochSecond(), l.id().toString());
    }

    /** 옵션·관리비 포함 항목을 통째로 바꾼다. 매물 행을 잠근 트랜잭션 안에서 호출한다. */
    void replaceFeatures(UUID listingId, Listing.Details details) {
        jdbc.update("DELETE FROM listing_features WHERE listing_id = ?", listingId.toString());
        for (String code : details.options()) insertFeature(listingId, OPTION, code);
        for (String code : details.maintenanceIncluded()) insertFeature(listingId, FEE_INCLUDED, code);
    }

    private void insertFeature(UUID listingId, String kind, String code) {
        jdbc.update("INSERT INTO listing_features (listing_id, kind, code) VALUES (?, ?, ?)",
                listingId.toString(), kind, code);
    }

    /** 옵션·관리비 포함 항목을 한 번의 조회로 붙인다. */
    private List<Listing> withFeatures(List<Listing> listings) {
        if (listings.isEmpty()) return listings;
        Map<String, List<String>> options = new HashMap<>(), fees = new HashMap<>();
        String marks = String.join(", ", java.util.Collections.nCopies(listings.size(), "?"));
        jdbc.query("SELECT listing_id, kind, code FROM listing_features WHERE listing_id IN (" + marks
                + ") ORDER BY code", rs -> {
            var target = OPTION.equals(rs.getString("kind")) ? options : fees;
            target.computeIfAbsent(rs.getString("listing_id").trim(), key -> new ArrayList<>()).add(rs.getString("code"));
        }, listings.stream().map(l -> l.id().toString()).toArray());
        return listings.stream().map(l -> {
            Listing.Details d = l.details();
            String key = l.id().toString();
            return l.withDetails(new Listing.Details(d.propertyType(), d.transactionType(), d.roomStructure(),
                    d.salePriceWon(), d.depositWon(), d.monthlyRentWon(), d.maintenanceFeeWon(),
                    List.copyOf(fees.getOrDefault(key, List.of())), d.areaM2(), d.supplyAreaM2(), d.floor(),
                    d.totalFloors(), d.roomCount(), d.bathroomCount(), d.direction(), d.directionBasis(),
                    d.approvalDate(), d.parkingAvailable(), d.heatingType(), d.moveInType(), d.moveInDate(),
                    d.minContractMonths(), d.petsAllowed(), d.moveInRegistration(), d.jeonseLoanAvailable(),
                    List.copyOf(options.getOrDefault(key, List.of()))));
        }).toList();
    }

    void insertTour(UUID id, UUID listingId, UUID jobId, Instant now) {
        jdbc.update("""
                INSERT INTO listing_tours (id, listing_id, job_id, review_status, created_at)
                VALUES (?, ?, ?, ?, ?)
                """, id.toString(), listingId.toString(), jobId.toString(), ListingTour.ReviewStatus.PENDING.name(),
                now.getEpochSecond());
    }

    List<ListingTour> findTours(UUID listingId) {
        return jdbc.query(SELECT_TOUR + "WHERE listing_id = ? ORDER BY created_at DESC, id",
                ListingRepository::readTour, listingId.toString());
    }

    /** 매물 ID를 함께 조건으로 걸어, 다른 매물의 투어를 이 매물의 경로로 바꾸지 못하게 한다. */
    Optional<ListingTour> findTourForUpdate(UUID listingId, UUID tourId) {
        return jdbc.query(SELECT_TOUR + "WHERE id = ? AND listing_id = ? FOR UPDATE", ListingRepository::readTour,
                tourId.toString(), listingId.toString()).stream().findFirst();
    }

    void updateReview(ListingTour tour) {
        jdbc.update("""
                UPDATE listing_tours SET review_status = ?, reviewed_by = ?, reviewed_at = ?, approved_at = ?
                WHERE id = ?
                """, tour.reviewStatus().name(), tour.reviewedBy() == null ? null : tour.reviewedBy().toString(),
                seconds(tour.reviewedAt()), seconds(tour.approvedAt()), tour.id().toString());
    }

    private static Long seconds(Instant instant) {
        return instant == null ? null : instant.getEpochSecond();
    }

    private static UUID uuid(ResultSet rs, String column) throws SQLException {
        String value = rs.getString(column);
        return value == null ? null : UUID.fromString(value.trim());
    }

    private static Instant instant(ResultSet rs, String column) throws SQLException {
        Long value = rs.getObject(column, Long.class);
        return value == null ? null : Instant.ofEpochSecond(value);
    }

    private static Listing readListing(ResultSet rs, int row) throws SQLException {
        Listing.Details details = new Listing.Details(
                code(rs, "property_type", Listing.PropertyType.class),
                code(rs, "transaction_type", Listing.TransactionType.class),
                code(rs, "room_structure", Listing.RoomStructure.class),
                rs.getObject("sale_price_won", Long.class), rs.getObject("deposit_won", Long.class),
                rs.getObject("monthly_rent_won", Long.class), rs.getObject("maintenance_fee_won", Long.class),
                List.of(), rs.getBigDecimal("area_m2"), rs.getBigDecimal("supply_area_m2"),
                rs.getObject("floor_number", Integer.class), rs.getObject("total_floors", Integer.class),
                rs.getObject("room_count", Integer.class), rs.getObject("bathroom_count", Integer.class),
                code(rs, "direction", Listing.Direction.class), code(rs, "direction_basis", Listing.DirectionBasis.class),
                rs.getObject("approval_date", LocalDate.class), rs.getObject("parking_available", Boolean.class),
                code(rs, "heating_type", Listing.HeatingType.class), code(rs, "move_in_type", Listing.MoveInType.class),
                rs.getObject("move_in_date", LocalDate.class), rs.getObject("min_contract_months", Integer.class),
                rs.getObject("pets_allowed", Boolean.class), rs.getObject("move_in_registration", Boolean.class),
                rs.getObject("jeonse_loan_available", Boolean.class), List.of());
        return new Listing(uuid(rs, "id"), uuid(rs, "owner_id"), Listing.Status.valueOf(rs.getString("status")),
                rs.getString("title"), rs.getString("description"), rs.getString("address"),
                rs.getString("address_detail"), rs.getString("building_name"), rs.getString("region_name"),
                rs.getBigDecimal("latitude"), rs.getBigDecimal("longitude"),
                rs.getBigDecimal("approx_latitude"), rs.getBigDecimal("approx_longitude"), details,
                uuid(rs, "published_tour_id"), readHidden(rs), instant(rs, "created_at"), instant(rs, "updated_at"));
    }

    /** V11 이전에 숨긴 매물은 기록이 없다. 세 값이 모두 NULL이면 기록 없음으로 본다. */
    private static Listing.Hidden readHidden(ResultSet rs) throws SQLException {
        String reason = rs.getString("hidden_reason");
        UUID by = uuid(rs, "hidden_by");
        Instant at = instant(rs, "hidden_at");
        return reason == null && by == null && at == null ? null : new Listing.Hidden(reason, by, at);
    }

    private static <E extends Enum<E>> E code(ResultSet rs, String column, Class<E> type) throws SQLException {
        String value = rs.getString(column);
        return value == null ? null : Enum.valueOf(type, value);
    }

    private static String name(Enum<?> value) {
        return value == null ? null : value.name();
    }

    private static ListingTour readTour(ResultSet rs, int row) throws SQLException {
        return new ListingTour(uuid(rs, "id"), uuid(rs, "listing_id"), uuid(rs, "job_id"),
                ListingTour.ReviewStatus.valueOf(rs.getString("review_status")), uuid(rs, "reviewed_by"),
                instant(rs, "reviewed_at"), instant(rs, "approved_at"), instant(rs, "created_at"));
    }
}
