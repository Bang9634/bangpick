package io.bangpick.backend.media;

import static io.bangpick.backend.media.MediaStorage.Access.READ;

import io.bangpick.backend.media.MediaJob.Status;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** 매물 기능이 쓰는 작업 조회와 결과 읽기 권한 발급. 작업 상태 변경은 제공하지 않는다. */
public class ListingMedia {
    private static final Duration READ_GRANT_DURATION = Duration.ofMinutes(5);

    public record JobSummary(UUID jobId, String status, String errorCode, int attemptCount, Instant createdAt) {}

    /** 회수할 때 쓰는 권한 ID를 함께 담는다. 권한 ID와 URL은 응답·로그에 넣지 않는다. */
    public record ResultLink(MediaTransfer transfer, String grantId) {
        @Override public String toString() { return "ResultLink[redacted]"; }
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

    /** RESULT_READY 작업의 결과 파일에 5분 읽기 권한을 발급한다. 결과가 없으면 비어 있다. */
    public Optional<ResultLink> readResult(UUID jobId) {
        return repository.findById(jobId).filter(job -> job.status() == Status.RESULT_READY).map(job -> {
            Instant expires = Instant.now().plus(READ_GRANT_DURATION);
            var grant = storage.grant(job.resultKey(), READ, expires);
            return new ResultLink(new MediaTransfer(grant.url(), "GET", expires, job.resultBytes()), grant.id());
        });
    }

    public void revoke(ResultLink link) {
        storage.revoke(link.grantId());
    }
}
