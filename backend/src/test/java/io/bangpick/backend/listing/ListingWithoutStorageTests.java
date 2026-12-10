package io.bangpick.backend.listing;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import io.bangpick.backend.auth.TestSessions;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;

/** 로그인은 켜고 스토리지는 끈 설정. 매물 정보는 다루되 파일이 필요한 경로만 503이다. */
@SpringBootTest(properties = {
        "bangpick.auth.enabled=true",
        "bangpick.auth.web-origin=http://localhost:8088",
        "bangpick.auth.google-client-id=test-client",
        "bangpick.auth.google-client-secret=test-secret",
        "bangpick.media.enabled=false",
        "spring.datasource.url=jdbc:h2:mem:listings_no_storage;MODE=MySQL;DB_CLOSE_DELAY=-1",
        "spring.datasource.username=sa", "spring.datasource.password="
})
@AutoConfigureMockMvc
class ListingWithoutStorageTests {
    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;

    @Test
    void storageRoutesReturnServiceUnavailable() throws Exception {
        String member = UUID.randomUUID().toString();
        String listing = UUID.randomUUID().toString();
        String job = UUID.randomUUID().toString();
        String tour = UUID.randomUUID().toString();
        jdbc.update("INSERT INTO members (id, identity_provider, provider_subject) VALUES (?, 'google', ?)",
                member, member.getBytes());
        jdbc.update("""
                INSERT INTO listings (id, owner_id, status, title, address, region_name, latitude, longitude,
                    approx_latitude, approx_longitude, deposit_won, monthly_rent_won, created_at, updated_at)
                VALUES (?, ?, 'DRAFT', '매물', '주소', '지역', 37.5, 127.0, 37.505, 127.005, 1, 1, 1, 1)
                """, listing, member);
        jdbc.update("""
                INSERT INTO media_jobs (id, owner_id, status, video_type, video_bytes, upload_expires, result_key,
                    result_bytes, listing_id)
                VALUES (?, ?, 'RESULT_READY', 'video/mp4', 10, 0, 'outputs/a/b/room.ply', 80, ?)
                """, job, member, listing);
        jdbc.update("INSERT INTO listing_tours (id, listing_id, job_id, review_status, created_at) VALUES (?, ?, ?, 'APPROVED', 1)",
                tour, listing, job);
        jdbc.update("UPDATE listings SET status = 'PUBLISHED', published_tour_id = ? WHERE id = ?", tour, listing);

        var session = TestSessions.member(UUID.fromString(member));
        assertThat(mvc.perform(get("/api/listings/" + listing).contextPath("/api").session(session))
                .andReturn().getResponse().getStatus()).isEqualTo(200);
        assertThat(mvc.perform(get("/api/listings/" + listing + "/jobs").contextPath("/api").session(session))
                .andReturn().getResponse().getStatus()).isEqualTo(503);
        assertThat(mvc.perform(get("/api/public/listings/" + listing).contextPath("/api"))
                .andReturn().getResponse().getStatus()).isEqualTo(200);
        assertThat(mvc.perform(post("/api/public/listings/" + listing + "/tour").contextPath("/api"))
                .andReturn().getResponse().getStatus()).isEqualTo(503);
    }
}
