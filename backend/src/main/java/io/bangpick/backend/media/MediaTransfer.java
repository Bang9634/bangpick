package io.bangpick.backend.media;

import java.net.URI;
import java.time.Instant;

/** 브라우저·Worker가 스토리지와 직접 주고받을 때 쓰는 임시 전송 정보. URL은 로그에 남기지 않는다. */
public record MediaTransfer(URI url, String method, Instant expiresAt, long sizeBytes) {
    @Override public String toString() { return "MediaTransfer[method=" + method + ", sizeBytes=" + sizeBytes + "]"; }
}
