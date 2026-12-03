package io.bangpick.backend.media;

import static org.assertj.core.api.Assertions.assertThat;

import io.bangpick.backend.media.MediaJob.Status;
import java.time.Instant;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

/** 작업 행의 생성·변경 시각 기록. updated_at은 점유 연장(heartbeat)을 제외한 작업 변경 시각이다. */
class MediaJobTimestampTests {
    private static final long STALE = 1L;

    private JdbcTemplate jdbc;
    private MediaJobRepository repository;

    @BeforeEach
    void migrate() {
        String url = "jdbc:h2:mem:timestamps_" + UUID.randomUUID().toString().replace("-", "")
                + ";MODE=MySQL;DB_CLOSE_DELAY=-1";
        Flyway.configure().dataSource(url, "sa", "").load().migrate();
        jdbc = new JdbcTemplate(new DriverManagerDataSource(url, "sa", ""));
        repository = new MediaJobRepository(jdbc);
    }

    @Test
    void newUploadRecordsCreationAndUpdateTimes() {
        long before = Instant.now().getEpochSecond();
        UUID id = upload();
        long after = Instant.now().getEpochSecond();

        assertThat(createdAt(id)).isBetween(before, after);
        assertThat(updatedAt(id)).isEqualTo(createdAt(id));
    }

    @Test
    void stateChangesUpdateOnlyTheUpdateTime() {
        UUID id = upload();
        long created = createdAt(id);
        UUID lease = UUID.randomUUID();
        Instant leaseExpires = Instant.now().plusSeconds(3600);

        assertBumps(id, created, () -> repository.markInputQueued(id, Instant.now()));
        assertBumps(id, created, () -> repository.assignLease(id, lease, leaseExpires));
        assertBumps(id, created, () -> repository.recordResultUpload(id, "grant", "outputs/key/room.ply", 80));
        assertBumps(id, created, () -> repository.markResultReady(id));
    }

    @Test
    void failureAndRecoveryUpdateTheUpdateTime() {
        UUID id = upload();
        long created = createdAt(id);
        repository.markInputQueued(id, Instant.now());
        UUID first = UUID.randomUUID();
        repository.assignLease(id, first, Instant.now().plusSeconds(3600));
        assertBumps(id, created, () -> repository.recordFailure(id, first, Status.QUEUED, Instant.now(), "PROCESSING_FAILED"));

        UUID second = UUID.randomUUID();
        repository.assignLease(id, second, Instant.ofEpochSecond(10));
        assertBumps(id, created, () -> repository.recordExpiredRecovery(id, second, Instant.now(), Status.FAILED, null));
    }

    @Test
    void heartbeatLeaseExtensionDoesNotCountAsAJobChange() {
        UUID id = upload();
        repository.markInputQueued(id, Instant.now());
        UUID lease = UUID.randomUUID();
        repository.assignLease(id, lease, Instant.now().plusSeconds(60));
        jdbc.update("UPDATE media_jobs SET updated_at = ? WHERE id = ?", STALE, id.toString());

        assertThat(repository.extendLease(id, lease, Instant.now(), Instant.now().plusSeconds(3600))).isEqualTo(1);

        assertThat(updatedAt(id)).isEqualTo(STALE);
    }

    private void assertBumps(UUID id, long created, Runnable change) {
        jdbc.update("UPDATE media_jobs SET updated_at = ? WHERE id = ?", STALE, id.toString());
        long before = Instant.now().getEpochSecond();
        change.run();
        assertThat(updatedAt(id)).isGreaterThanOrEqualTo(before);
        assertThat(createdAt(id)).isEqualTo(created);
    }

    private UUID upload() {
        UUID id = UUID.randomUUID();
        repository.insertUpload(id, "owner", "video/mp4", 30, "input-grant", Instant.now().plusSeconds(900));
        return id;
    }

    private long createdAt(UUID id) {
        return jdbc.queryForObject("SELECT created_at FROM media_jobs WHERE id = ?", Long.class, id.toString());
    }

    private long updatedAt(UUID id) {
        return jdbc.queryForObject("SELECT updated_at FROM media_jobs WHERE id = ?", Long.class, id.toString());
    }
}
