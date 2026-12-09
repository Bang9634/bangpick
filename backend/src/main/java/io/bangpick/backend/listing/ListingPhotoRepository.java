package io.bangpick.backend.listing;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;

final class ListingPhotoRepository {
    private static final String SELECT = """
            SELECT id, listing_id, object_key, content_type, size_bytes, status, sort_order, upload_grant_id, created_at
            FROM listing_photos
            """;

    private final JdbcTemplate jdbc;

    ListingPhotoRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** READY를 순서대로, 이어서 UPLOADING을 만든 순서대로 돌려준다. */
    List<ListingPhoto> findByListing(UUID listingId) {
        return jdbc.query(SELECT + """
                WHERE listing_id = ?
                ORDER BY CASE WHEN status = 'READY' THEN 0 ELSE 1 END, sort_order, created_at, id
                """, ListingPhotoRepository::read, listingId.toString());
    }

    Optional<ListingPhoto> find(UUID listingId, UUID photoId) {
        return jdbc.query(SELECT + "WHERE id = ? AND listing_id = ?", ListingPhotoRepository::read,
                photoId.toString(), listingId.toString()).stream().findFirst();
    }

    int count(UUID listingId) {
        Integer count = jdbc.queryForObject("SELECT COUNT(*) FROM listing_photos WHERE listing_id = ?", Integer.class,
                listingId.toString());
        return count == null ? 0 : count;
    }

    void insertUploading(UUID id, UUID listingId, String key, String contentType, long sizeBytes, Instant now) {
        jdbc.update("""
                INSERT INTO listing_photos (id, listing_id, object_key, content_type, size_bytes, status, created_at)
                VALUES (?, ?, ?, ?, ?, 'UPLOADING', ?)
                """, id.toString(), listingId.toString(), key, contentType, sizeBytes, now.getEpochSecond());
    }

    /** 아직 UPLOADING인 행에만 권한 ID를 기록한다. 그사이 지워졌으면 false. */
    boolean saveGrant(UUID id, String grantId) {
        return jdbc.update("UPDATE listing_photos SET upload_grant_id = ? WHERE id = ? AND status = 'UPLOADING'",
                grantId, id.toString()) == 1;
    }

    /** UPLOADING 사진만 READY로 바꾸고 맨 뒤 순서를 준다. 바꿨으면 true. */
    boolean markReady(UUID listingId, UUID id) {
        Integer next = jdbc.queryForObject("""
                SELECT COALESCE(MAX(sort_order) + 1, 0) FROM listing_photos WHERE listing_id = ? AND status = 'READY'
                """, Integer.class, listingId.toString());
        return jdbc.update("""
                UPDATE listing_photos SET status = 'READY', sort_order = ?, upload_grant_id = NULL
                WHERE id = ? AND status = 'UPLOADING'
                """, next, id.toString()) == 1;
    }

    void updateOrder(UUID id, int position) {
        jdbc.update("UPDATE listing_photos SET sort_order = ? WHERE id = ?", position, id.toString());
    }

    void delete(UUID id) {
        jdbc.update("DELETE FROM listing_photos WHERE id = ?", id.toString());
    }

    private static ListingPhoto read(ResultSet rs, int row) throws SQLException {
        return new ListingPhoto(UUID.fromString(rs.getString("id").trim()), UUID.fromString(rs.getString("listing_id").trim()),
                rs.getString("object_key"), rs.getString("content_type"), rs.getLong("size_bytes"),
                ListingPhoto.Status.valueOf(rs.getString("status")), rs.getObject("sort_order", Integer.class),
                rs.getString("upload_grant_id"), Instant.ofEpochSecond(rs.getLong("created_at")));
    }
}
