package io.bangpick.backend.media;

import static io.bangpick.backend.media.MediaStorage.Access.READ;
import static io.bangpick.backend.media.MediaStorage.Access.WRITE;

import io.bangpick.backend.media.MediaJob.Status;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** 매물 기능이 쓰는 작업 조회와 결과 읽기 권한 발급. 작업 상태 변경은 제공하지 않는다. */
public class ListingMedia {
    private static final org.slf4j.Logger log = org.slf4j.LoggerFactory.getLogger(ListingMedia.class);
    private static final Duration READ_GRANT_DURATION = Duration.ofMinutes(5);
    private static final Duration WRITE_GRANT_DURATION = Duration.ofMinutes(15);

    public record JobSummary(UUID jobId, String status, String errorCode, int attemptCount, Instant createdAt) {}

    /** 회수할 때 쓰는 권한 ID를 함께 담는다. 권한 ID와 URL은 응답·로그에 넣지 않는다. */
    public record ResultLink(MediaTransfer transfer, String grantId) {
        @Override public String toString() { return "ResultLink[redacted]"; }
    }

    /** PLY와 선택적인 충돌 GLB·메타데이터의 읽기 정보 및 회수할 권한 ID. */
    public record ResultFiles(MediaTransfer transfer, MediaTransfer collision, MediaTransfer metadata, List<String> grantIds) {
        @Override public String toString() { return "ResultFiles[redacted]"; }
    }

    /**
     * 결과 파일들의 읽기 권한을 같은 만료 시각으로 발급한다. 실패하면 이미 발급한 권한을 모두 회수한다.
     */
    static ResultFiles readFiles(MediaStorage storage, MediaJob job, Instant expires) {
        var ply = storage.grant(job.resultKey(), READ, expires);
        MediaTransfer collision = null;
        MediaTransfer metadata = null;
        List<String> ids = new java.util.ArrayList<>(List.of(ply.id()));
        try {
            if (job.collisionKey() != null) {
                var glb = storage.grant(job.collisionKey(), READ, expires);
                ids.add(glb.id());
                collision = new MediaTransfer(glb.url(), "GET", expires, job.collisionBytes());
            }
            if (job.metadataKey() != null) {
                var json = storage.grant(job.metadataKey(), READ, expires);
                ids.add(json.id());
                metadata = new MediaTransfer(json.url(), "GET", expires, job.metadataBytes());
            }
            return new ResultFiles(new MediaTransfer(ply.url(), "GET", expires, job.resultBytes()),
                    collision, metadata, List.copyOf(ids));
        } catch (RuntimeException failure) {
            for (String id : ids) {
                try {
                    storage.revoke(id);
                } catch (RuntimeException cleanupFailure) {
                    failure.addSuppressed(cleanupFailure);
                }
            }
            throw failure;
        }
    }

    private final MediaJobRepository repository;
    private final MediaStorage storage;

    ListingMedia(MediaJobRepository repository, MediaStorage storage) {
        this.repository = repository;
        this.storage = storage;
    }

    public List<JobSummary> jobsOf(UUID listingId) {
        return repository.findByListing(listingId).stream().map(job -> {
            var detail = MediaJobs.detail(job);
            return new JobSummary(job.id(), job.status().name(), detail.errorCode(), job.attemptCount(), job.createdAt());
        }).toList();
    }

    /** RESULT_READY 작업의 결과 파일들에 5분 읽기 권한을 발급한다. 결과가 없으면 비어 있다. */
    public Optional<ResultFiles> readResult(UUID jobId) {
        return repository.findById(jobId).filter(job -> job.status() == Status.RESULT_READY)
                .map(job -> readFiles(storage, job, Instant.now().plus(READ_GRANT_DURATION)));
    }

    /** 권한을 모두 회수한다. 하나가 실패해도 나머지는 계속 회수하고, URL·권한 ID 없이 기록만 남긴다. */
    public void revoke(ResultFiles files) {
        for (String id : files.grantIds()) {
            try {
                storage.revoke(id);
            } catch (RuntimeException failure) {
                log.warn("Could not revoke a result read grant");
            }
        }
    }

    public void revoke(ResultLink link) {
        storage.revoke(link.grantId());
    }

    // 매물 사진처럼 작업과 무관한 객체의 전송. 키 형식과 크기 제한은 매물 기능이 정한다.

    /** 객체 하나에 15분 쓰기 권한을 발급한다. */
    public ResultLink grantUpload(String key, long sizeBytes) {
        Instant expires = Instant.now().plus(WRITE_GRANT_DURATION);
        var grant = storage.grant(key, WRITE, expires);
        return new ResultLink(new MediaTransfer(grant.url(), "PUT", expires, sizeBytes), grant.id());
    }

    /** 객체 하나에 5분 읽기 권한을 발급한다. */
    public ResultLink grantRead(String key, long sizeBytes) {
        Instant expires = Instant.now().plus(READ_GRANT_DURATION);
        var grant = storage.grant(key, READ, expires);
        return new ResultLink(new MediaTransfer(grant.url(), "GET", expires, sizeBytes), grant.id());
    }

    /** 권한 ID로 회수한다. 없거나 이미 회수됐으면 성공으로 본다. */
    public void revokeGrant(String grantId) {
        storage.revoke(grantId);
    }

    /** 저장된 객체 크기. 객체가 없으면 409를 던진다. */
    public long objectSize(String key) {
        return storage.size(key);
    }

    /** 객체를 지운다. 이미 없으면 성공으로 본다. */
    public void deleteObject(String key) {
        storage.delete(key);
    }
}
