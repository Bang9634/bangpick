package io.bangpick.backend.media;

import java.util.UUID;

/**
 * 작업과 매물을 잇는 지점. media 패키지가 매물 구현에 의존하지 않도록 이 인터페이스만 두고,
 * 매물 기능이 켜진 환경에서 listing 패키지가 구현한다.
 */
public interface ListingLink {
    /** 매물이 이 소유자의 업로드 대상인지 확인한다. 없거나 남의 매물이면 404, 숨긴 매물이면 409를 던진다. */
    void requireUploadTarget(UUID listingId, String ownerId);

    /** 매물에 연결된 작업이 RESULT_READY가 되는 트랜잭션 안에서 한 번 호출된다. */
    void resultReady(UUID listingId, UUID jobId);
}
