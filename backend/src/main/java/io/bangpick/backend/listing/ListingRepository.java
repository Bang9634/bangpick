package io.bangpick.backend.listing;

import java.math.BigDecimal;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;

final class ListingRepository {
    private static final String SELECT_LISTING = """
            SELECT id, owner_id, status, title, description, address, region_name, latitude, longitude,
                   approx_latitude, approx_longitude, deposit_won, monthly_rent_won, area_m2, room_type,
                   published_tour_id, created_at, updated_at
            FROM listings
            """;
    private static final String SELECT_TOUR = """
            SELECT id, listing_id, job_id, review_status, reviewed_by, reviewed_at, approved_at, created_at
            FROM listing_tours
            """;

    record PublishedTour(UUID tourId, UUID jobId) {}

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
        return jdbc.query(SELECT_LISTING + "WHERE id = ?", ListingRepository::readListing, id.toString())
                .stream().findFirst();
    }

    // 매물·투어 상태 변경은 매물 행을 먼저 잠근 뒤 투어 행을 잠근다. 순서를 지켜야 교착을 피한다.
    Optional<Listing> findByIdForUpdate(UUID id) {
        return jdbc.query(SELECT_LISTING + "WHERE id = ? FOR UPDATE", ListingRepository::readListing, id.toString())
                .stream().findFirst();
    }

    List<Listing> findByOwner(UUID ownerId) {
        return jdbc.query(SELECT_LISTING + "WHERE owner_id = ? ORDER BY created_at DESC, id",
                ListingRepository::readListing, ownerId.toString());
    }

    /** 근사 좌표만으로 거른다. 정확한 좌표로 거르면 범위를 좁혀 가며 실제 위치를 추적할 수 있다. */
    List<Listing> findPublishedInArea(BigDecimal minLat, BigDecimal maxLat, BigDecimal minLng, BigDecimal maxLng,
                                      int limit) {
        return jdbc.query(SELECT_LISTING + """
                WHERE status = ? AND approx_latitude BETWEEN ? AND ? AND approx_longitude BETWEEN ? AND ?
                ORDER BY id LIMIT ?
                """, ListingRepository::readListing, Listing.Status.PUBLISHED.name(),
                minLat, maxLat, minLng, maxLng, limit);
    }

    Optional<PublishedTour> findPublishedTour(UUID listingId) {
        return jdbc.query("""
                SELECT t.id, t.job_id FROM listings l
                JOIN listing_tours t ON t.id = l.published_tour_id AND t.listing_id = l.id
                WHERE l.id = ? AND l.status = ? AND t.review_status = ?
                """, (rs, i) -> new PublishedTour(uuid(rs, "id"), uuid(rs, "job_id")), listingId.toString(),
                Listing.Status.PUBLISHED.name(), ListingTour.ReviewStatus.APPROVED.name()).stream().findFirst();
    }

    void update(Listing listing, Instant now) {
        jdbc.update("""
                UPDATE listings SET status = ?, title = ?, description = ?, address = ?, region_name = ?,
                    latitude = ?, longitude = ?, approx_latitude = ?, approx_longitude = ?,
                    deposit_won = ?, monthly_rent_won = ?, area_m2 = ?, room_type = ?, published_tour_id = ?,
                    updated_at = ?
                WHERE id = ?
                """, listing.status().name(), listing.title(), listing.description(), listing.address(),
                listing.regionName(), listing.latitude(), listing.longitude(), listing.approxLatitude(),
                listing.approxLongitude(), listing.depositWon(), listing.monthlyRentWon(), listing.areaM2(),
                listing.roomType() == null ? null : listing.roomType().name(),
                listing.publishedTourId() == null ? null : listing.publishedTourId().toString(),
                now.getEpochSecond(), listing.id().toString());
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
        String roomType = rs.getString("room_type");
        return new Listing(uuid(rs, "id"), uuid(rs, "owner_id"), Listing.Status.valueOf(rs.getString("status")),
                rs.getString("title"), rs.getString("description"), rs.getString("address"),
                rs.getString("region_name"), rs.getBigDecimal("latitude"), rs.getBigDecimal("longitude"),
                rs.getBigDecimal("approx_latitude"), rs.getBigDecimal("approx_longitude"),
                rs.getObject("deposit_won", Long.class), rs.getObject("monthly_rent_won", Long.class),
                rs.getBigDecimal("area_m2"), roomType == null ? null : Listing.RoomType.valueOf(roomType),
                uuid(rs, "published_tour_id"), instant(rs, "created_at"), instant(rs, "updated_at"));
    }

    private static ListingTour readTour(ResultSet rs, int row) throws SQLException {
        return new ListingTour(uuid(rs, "id"), uuid(rs, "listing_id"), uuid(rs, "job_id"),
                ListingTour.ReviewStatus.valueOf(rs.getString("review_status")), uuid(rs, "reviewed_by"),
                instant(rs, "reviewed_at"), instant(rs, "approved_at"), instant(rs, "created_at"));
    }
}
