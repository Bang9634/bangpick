package io.bangpick.backend.media;

import static org.springframework.http.HttpStatus.CONFLICT;

import java.net.URI;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.web.server.ResponseStatusException;

/** 다른 패키지의 통합 테스트가 쓰는 메모리 스토리지. 발급한 권한과 저장 객체만 기록한다. */
public class TestMediaStorage implements MediaStorage {
    public record Permission(String key, String access) {}

    @TestConfiguration(proxyBeanMethods = false)
    public static class Config {
        @Bean @Primary
        public TestMediaStorage testMediaStorage() { return new TestMediaStorage(); }
    }

    private final Map<String, Permission> grants = new ConcurrentHashMap<>();
    private final Map<String, Long> objects = new ConcurrentHashMap<>();
    private volatile Runnable afterGrant = () -> {};

    @Override public Grant grant(String key, Access access, Instant expiresAt) {
        String id = UUID.randomUUID().toString();
        grants.put(id, new Permission(key, access.name()));
        afterGrant.run();
        return new Grant(id, URI.create("https://storage.example.test/" + id));
    }

    @Override public long size(String key) {
        Long size = objects.get(key);
        if (size == null) throw new ResponseStatusException(CONFLICT);
        return size;
    }

    @Override public void revoke(String grantId) {
        if (grantId != null) grants.remove(grantId);
    }

    @Override public void delete(String key) {
        if (failDeletes) throw new ResponseStatusException(org.springframework.http.HttpStatus.BAD_GATEWAY);
        objects.remove(key);
    }

    private volatile boolean failDeletes;

    /** 객체 삭제를 스토리지 오류(502)로 실패시킨다. 부분 실패를 재현할 때 쓴다. */
    public void failDeletes(boolean fail) { failDeletes = fail; }

    public boolean hasObject(String key) { return objects.containsKey(key); }

    /** 발급 직후 실행할 동작. 발급과 다른 요청이 겹치는 상황을 재현할 때 쓴다. */
    public void afterGrant(Runnable action) { afterGrant = action; }

    /** 아직 회수되지 않은 권한 중 키가 prefix로 시작하고 접근 종류가 같은 것이 있는지. */
    public boolean hasGrant(String keyPrefix, String access) {
        return grants.values().stream().anyMatch(p -> p.key().startsWith(keyPrefix) && p.access().equals(access));
    }

    public long countGrants(String keyPrefix, String access) {
        return grants.values().stream().filter(p -> p.key().startsWith(keyPrefix) && p.access().equals(access)).count();
    }

    public Permission permission(String url) { return grants.get(URI.create(url).getPath().substring(1)); }

    public void put(String url, long bytes) {
        Permission permission = permission(url);
        if (permission == null || !permission.access().equals("WRITE")) throw new IllegalStateException("No write grant");
        objects.put(permission.key(), bytes);
    }
}
