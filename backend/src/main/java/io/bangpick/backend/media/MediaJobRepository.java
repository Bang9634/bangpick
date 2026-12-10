package io.bangpick.backend.media;

import io.bangpick.backend.media.MediaJob.Status;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;

final class MediaJobRepository {
    private static final String SELECT_JOB = """
            SELECT id, owner_id, status, video_type, video_bytes, input_par_id, upload_expires,
                   lease_id, lease_expires, available_at, attempt_count, last_failure_lease_id, last_error_code,
                   result_par_id, result_key, result_bytes, collision_par_id, collision_key, collision_bytes,
                   metadata_par_id, metadata_key, metadata_bytes,
                   listing_id, created_at
            FROM media_jobs
            """;

    private final JdbcTemplate jdbc;

    MediaJobRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    Optional<MediaJob> findById(UUID id) {
        return queryJob(SELECT_JOB + "WHERE id = ?", id);
    }

    // 조회와 상태 변경이 같은 서비스 트랜잭션에 있어야 행 잠금이 유지된다.
    Optional<MediaJob> findByIdForUpdate(UUID id) {
        return queryJob(SELECT_JOB + "WHERE id = ? FOR UPDATE", id);
    }

    List<MediaJob> findByListing(UUID listingId) {
        return jdbc.query(SELECT_JOB + "WHERE listing_id = ? ORDER BY created_at DESC, id",
                MediaJobRepository::readJob, listingId.toString());
    }

    /**
     * 실행 가능한 행을 대기 시각·ID 순으로 잠근다. 이미 잠긴 행은 건너뛰므로
     * 동시 요청 간 절대적인 FIFO 순서를 보장하지 않는다. 호출자는 점유 기록까지
     * 같은 짧은 트랜잭션에서 끝내야 중복 점유를 막을 수 있다.
     */
    Optional<UUID> findNextQueuedForUpdate(Instant now, int maxAttempts) {
        return jdbc.query("""
                SELECT id FROM media_jobs
                WHERE status = ? AND available_at <= ? AND attempt_count < ?
                ORDER BY queued_at, id
                LIMIT 1 FOR UPDATE SKIP LOCKED
                """, (rs, rowNumber) -> UUID.fromString(rs.getString("id")),
                Status.QUEUED.name(), now.getEpochSecond(), maxAttempts).stream().findFirst();
    }

    void insertUpload(UUID id, String ownerId, String videoType, long videoBytes,
                      String inputGrantId, Instant uploadExpiresAt) {
        insertUpload(id, ownerId, videoType, videoBytes, inputGrantId, uploadExpiresAt, null);
    }

    void insertUpload(UUID id, String ownerId, String videoType, long videoBytes,
                      String inputGrantId, Instant uploadExpiresAt, UUID listingId) {
        long now = nowSeconds();
        jdbc.update("""
                INSERT INTO media_jobs (id, owner_id, status, video_type, video_bytes, input_par_id, upload_expires,
                                        listing_id, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, id.toString(), ownerId, Status.UPLOADING.name(), videoType, videoBytes,
                inputGrantId, uploadExpiresAt.getEpochSecond(), listingId == null ? null : listingId.toString(), now, now);
    }

    void markInputQueued(UUID id, Instant queuedAt) {
        long seconds = queuedAt.getEpochSecond();

        jdbc.update("""
                UPDATE media_jobs
                SET status = ?, input_par_id = NULL,
                    queued_at = ?, available_at = ?, updated_at = ?
                WHERE id = ?
                """, Status.QUEUED.name(), seconds, seconds, seconds, id.toString());
    }

    void assignLease(UUID id, UUID leaseId, Instant leaseExpiresAt) {
        jdbc.update("""
                UPDATE media_jobs SET status = ?, lease_id = ?, lease_expires = ?,
                    attempt_count = attempt_count + 1,
                    last_failure_lease_id = NULL,
                    result_par_id = NULL, result_key = NULL, result_bytes = NULL,
                    collision_par_id = NULL, collision_key = NULL, collision_bytes = NULL,
                    metadata_par_id = NULL, metadata_key = NULL, metadata_bytes = NULL, updated_at = ? WHERE id = ?
                """, Status.PROCESSING.name(), leaseId.toString(), leaseExpiresAt.getEpochSecond(), nowSeconds(),
                id.toString());
    }

    void recordFailure(UUID id, UUID leaseId, Status nextStatus, Instant availableAt, String errorCode) {
        jdbc.update("""
                UPDATE media_jobs
                SET status = ?, available_at = ?, lease_id = NULL, lease_expires = NULL,
                    last_error_code = ?, last_failure_lease_id = ?, updated_at = ?
                WHERE id = ? AND status = ? AND lease_id = ?
                """, nextStatus.name(), availableAt == null ? null : availableAt.getEpochSecond(),
                errorCode, leaseId.toString(), nowSeconds(), id.toString(), Status.PROCESSING.name(),
                leaseId.toString());
    }

    /** 조회 후 점유가 바뀌었거나 만료 조건이 달라진 행에는 복구를 적용하지 않는다. */
    int recordExpiredRecovery(UUID id, UUID leaseId, Instant now, Status nextStatus, Instant availableAt) {
        return jdbc.update("""
                UPDATE media_jobs
                SET status = ?, available_at = ?, lease_id = NULL, lease_expires = NULL,
                    result_par_id = NULL, result_key = NULL, result_bytes = NULL,
                    collision_par_id = NULL, collision_key = NULL, collision_bytes = NULL,
                    metadata_par_id = NULL, metadata_key = NULL, metadata_bytes = NULL,
                    last_error_code = ?, last_failure_lease_id = ?, updated_at = ?
                WHERE id = ? AND status = ? AND lease_id = ? AND lease_expires <= ?
                """, nextStatus.name(), availableAt == null ? null : availableAt.getEpochSecond(),
                "LEASE_EXPIRED", leaseId.toString(), now.getEpochSecond(), id.toString(), Status.PROCESSING.name(),
                leaseId.toString(), now.getEpochSecond());
    }

    /** heartbeat는 작업 변경이 아니므로 updated_at을 바꾸지 않는다. 활동 여부는 lease_expires로 판단한다. */
    int extendLease(UUID id, UUID leaseId, Instant now, Instant leaseExpiresAt) {
        return jdbc.update("""
                UPDATE media_jobs SET lease_expires = ?
                WHERE id = ? AND status = ? AND lease_id = ? AND lease_expires > ?
                """, leaseExpiresAt.getEpochSecond(), id.toString(), Status.PROCESSING.name(),
                leaseId.toString(), now.getEpochSecond());
    }

    /** 결과 키가 바뀌므로 이전 충돌 파일과 메타데이터 정보도 지운다. */
    void recordResultUpload(UUID id, String resultGrantId, String resultKey, long resultBytes) {
        jdbc.update("""
                UPDATE media_jobs SET result_par_id = ?, result_key = ?, result_bytes = ?,
                    collision_par_id = NULL, collision_key = NULL, collision_bytes = NULL,
                    metadata_par_id = NULL, metadata_key = NULL, metadata_bytes = NULL, updated_at = ?
                WHERE id = ?
                """, resultGrantId, resultKey, resultBytes, nowSeconds(), id.toString());
    }

    void recordCollisionUpload(UUID id, String grantId, String key, long bytes) {
        jdbc.update("""
                UPDATE media_jobs SET collision_par_id = ?, collision_key = ?, collision_bytes = ?, updated_at = ?
                WHERE id = ?
                """, grantId, key, bytes, nowSeconds(), id.toString());
    }

    void recordMetadataUpload(UUID id, String grantId, String key, long bytes) {
        jdbc.update("""
                UPDATE media_jobs
                SET metadata_par_id = ?, metadata_key = ?, metadata_bytes = ?, updated_at = ?
                WHERE id = ?
                """, grantId, key, bytes, nowSeconds(), id.toString());
    }

    void clearCollision(UUID id) {
        jdbc.update("""
                UPDATE media_jobs SET collision_par_id = NULL, collision_key = NULL, collision_bytes = NULL, updated_at = ?
                WHERE id = ?
                """, nowSeconds(), id.toString());
    }

    void markResultReady(UUID id) {
        jdbc.update("""
                UPDATE media_jobs
                SET status = ?, result_par_id = NULL, collision_par_id = NULL,
                    metadata_par_id = NULL, updated_at = ?
                WHERE id = ?
                """, Status.RESULT_READY.name(), nowSeconds(), id.toString());
    }

    private static long nowSeconds() {
        return Instant.now().getEpochSecond();
    }

    private Optional<MediaJob> queryJob(String sql, UUID id) {
        return jdbc.query(sql, MediaJobRepository::readJob, id.toString()).stream().findFirst();
    }

    private static MediaJob readJob(ResultSet rs, int rowNumber) throws SQLException {
        String leaseId = rs.getString("lease_id");
        // 만료 시각은 Unix 초 단위로 저장하며, 아직 점유하지 않은 작업의 NULL은 그대로 읽는다.
        Long leaseExpires = rs.getObject("lease_expires", Long.class);
        Long availableAt = rs.getObject("available_at", Long.class);
        String lastFailureLeaseId = rs.getString("last_failure_lease_id");
        String listingId = rs.getString("listing_id");
        return new MediaJob(UUID.fromString(rs.getString("id")), rs.getString("owner_id"),
                Status.valueOf(rs.getString("status")), rs.getString("video_type"), rs.getLong("video_bytes"),
                rs.getString("input_par_id"), Instant.ofEpochSecond(rs.getLong("upload_expires")),
                leaseId == null ? null : UUID.fromString(leaseId),
                leaseExpires == null ? null : Instant.ofEpochSecond(leaseExpires),
                availableAt == null ? null : Instant.ofEpochSecond(availableAt), rs.getInt("attempt_count"),
                lastFailureLeaseId == null ? null : UUID.fromString(lastFailureLeaseId), rs.getString("last_error_code"),
                rs.getString("result_par_id"), rs.getString("result_key"), rs.getLong("result_bytes"),
                rs.getString("collision_par_id"), rs.getString("collision_key"), rs.getObject("collision_bytes", Long.class),
                rs.getString("metadata_par_id"), rs.getString("metadata_key"), rs.getObject("metadata_bytes", Long.class),
                listingId == null ? null : UUID.fromString(listingId.trim()),
                Instant.ofEpochSecond(rs.getLong("created_at")));
    }
}
