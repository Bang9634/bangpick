package io.bangpick.backend.listing;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;

import com.oracle.bmc.objectstorage.ObjectStorageClient;
import io.bangpick.backend.auth.TestSessions;
import io.bangpick.backend.media.TestMediaStorage;
import java.math.BigDecimal;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest(properties = {
        "bangpick.auth.enabled=true",
        "bangpick.auth.web-origin=http://localhost:8088",
        "bangpick.auth.google-client-id=test-client",
        "bangpick.auth.google-client-secret=test-secret",
        "bangpick.media.enabled=true",
        "bangpick.media.worker-token=" + ListingFlowTests.WORKER_TOKEN,
        "spring.datasource.url=jdbc:h2:mem:listings;MODE=MySQL;DB_CLOSE_DELAY=-1",
        "spring.datasource.username=sa", "spring.datasource.password="
})
@AutoConfigureMockMvc
@Import(TestMediaStorage.Config.class)
class ListingFlowTests {
    static final String WORKER_TOKEN = "example-worker-token-for-listing-tests";
    /** 서울 시청 부근. 근사 좌표는 0.01° 칸 중심인 37.565, 126.975다. */
    static final Map<String, Object> COMPLETE_FIELDS = Map.of(
            "address", "서울특별시 중구 세종대로 110 101호", "regionName", "서울 중구 태평로1가",
            "latitude", 37.566535, "longitude", 126.977969, "depositWon", 10_000_000, "monthlyRentWon", 600_000,
            "areaM2", 23.5, "transactionType", "MONTHLY", "description", "남향 원룸");
    static final Map<String, Object> HIDE = Map.of("reason", "허위 매물 신고 확인");

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired TestMediaStorage storage;
    @MockitoBean ObjectStorageClient ociClient;
    private final ObjectMapper json = new ObjectMapper();

    @AfterEach
    void resetStorageHook() {
        storage.afterGrant(() -> {});
        storage.failDeletes(false);
    }

    @Test
    void ownerPublishesAnApprovedTourAndVisitorsSeeOnlyApproximateLocation() throws Exception {
        var owner = session(member("USER"));
        String listing = createListing(owner, "  시청역 원룸 ");
        JsonNode created = call(200, get("/api/listings/" + listing), owner);
        assertThat(created.path("status").asString()).isEqualTo("DRAFT");
        assertThat(created.path("title").asString()).isEqualTo("시청역 원룸");

        JsonNode edited = call(200, patch("/api/listings/" + listing).with(csrf()), owner, COMPLETE_FIELDS);
        assertThat(edited.path("address").asString()).startsWith("서울특별시");
        assertThat(edited.path("approxLatitude").isMissingNode()).isTrue();

        String job = finishJob(owner, listing);
        JsonNode tours = call(200, get("/api/listings/" + listing + "/tours"), owner);
        assertThat(tours).hasSize(1);
        String tour = tours.get(0).path("tourId").asString();
        assertThat(tours.get(0).path("jobId").asString()).isEqualTo(job);
        assertThat(tours.get(0).path("reviewStatus").asString()).isEqualTo("PENDING");
        JsonNode jobs = call(200, get("/api/listings/" + listing + "/jobs"), owner);
        assertThat(jobs.get(0).path("status").asString()).isEqualTo("RESULT_READY");

        call(409, post("/api/listings/" + listing + "/publish").with(csrf()), owner, Map.of("tourId", tour));
        JsonNode approved = call(200, post("/api/listings/" + listing + "/tours/" + tour + "/approve").with(csrf()), owner);
        assertThat(approved.path("reviewStatus").asString()).isEqualTo("APPROVED");
        String approvedAt = approved.path("approvedAt").asString();
        // 중복 승인은 원본 보관 기한의 기준 시각을 바꾸지 않는다.
        assertThat(call(200, post("/api/listings/" + listing + "/tours/" + tour + "/approve").with(csrf()), owner)
                .path("approvedAt").asString()).isEqualTo(approvedAt);

        JsonNode published = call(200, post("/api/listings/" + listing + "/publish").with(csrf()), owner,
                Map.of("tourId", tour));
        assertThat(published.path("status").asString()).isEqualTo("PUBLISHED");
        assertThat(published.path("publishedTourId").asString()).isEqualTo(tour);
        // 공개 중인 버전은 반려할 수 없다.
        call(409, post("/api/listings/" + listing + "/tours/" + tour + "/reject").with(csrf()), owner);

        var area = mvc.perform(get("/api/public/listings").contextPath("/api")
                .param("bbox", "126.97,37.56,126.98,37.57")).andReturn().getResponse();
        assertThat(area.getStatus()).isEqualTo(200);
        assertThat(area.getHeader("Cache-Control")).isEqualTo("no-store");
        JsonNode found = json.readTree(area.getContentAsString()).get(0);
        assertThat(found.path("listingId").asString()).isEqualTo(listing);
        assertThat(found.path("approxLatitude").decimalValue()).isEqualByComparingTo("37.565");
        assertThat(found.path("approxLongitude").decimalValue()).isEqualByComparingTo("126.975");
        for (String hidden : new String[] {"address", "latitude", "longitude", "ownerId", "jobId", "publishedTourId"}) {
            assertThat(found.has(hidden)).as(hidden).isFalse();
        }
        JsonNode detail = call(200, get("/api/public/listings/" + listing), null);
        assertThat(detail.path("description").asString()).isEqualTo("남향 원룸");
        assertThat(detail.has("address")).isFalse();

        // 방문자 투어는 세션·CSRF 없이 공개 버전의 결과 파일 읽기 권한만 받는다.
        JsonNode opened = call(200, post("/api/public/listings/" + listing + "/tour"), null);
        assertThat(opened.path("tourId").asString()).isEqualTo(tour);
        assertThat(opened.path("transfer").path("method").asString()).isEqualTo("GET");
        var permission = storage.permission(opened.path("transfer").path("url").asString());
        assertThat(permission.access()).isEqualTo("READ");
        assertThat(permission.key()).startsWith("outputs/" + job + "/");

        call(200, post("/api/listings/" + listing + "/unpublish").with(csrf()), owner);
        call(404, post("/api/public/listings/" + listing + "/tour"), null);
        call(404, get("/api/public/listings/" + listing), null);
        // 공개 해제 후에는 반려할 수 있고, 반려는 최종 상태다.
        call(200, post("/api/listings/" + listing + "/tours/" + tour + "/reject").with(csrf()), owner);
        call(409, post("/api/listings/" + listing + "/tours/" + tour + "/approve").with(csrf()), owner);
        assertThat(jdbc.queryForObject("SELECT approved_at FROM listing_tours WHERE id = ?", Long.class, tour))
                .isNotNull();
    }

    @Test
    void anotherMemberCannotReadChangeOrUploadToTheListing() throws Exception {
        var alice = session(member("USER"));
        var bob = session(member("USER"));
        String aliceListing = createListing(alice, "앨리스 매물");
        String bobListing = createListing(bob, "밥 매물");
        call(200, patch("/api/listings/" + aliceListing).with(csrf()), alice, COMPLETE_FIELDS);
        String aliceTour = jdbc.queryForObject("SELECT id FROM listing_tours WHERE job_id = ?", String.class,
                finishJob(alice, aliceListing));

        call(404, get("/api/listings/" + aliceListing), bob);
        call(404, patch("/api/listings/" + aliceListing).with(csrf()), bob, Map.of("title", "탈취"));
        call(404, get("/api/listings/" + aliceListing + "/tours"), bob);
        call(404, get("/api/listings/" + aliceListing + "/jobs"), bob);
        call(404, post("/api/listings/" + aliceListing + "/tours/" + aliceTour + "/approve").with(csrf()), bob);
        // 자기 매물 경로에 남의 투어 ID를 넣어도 찾지 못한다.
        call(404, post("/api/listings/" + bobListing + "/tours/" + aliceTour + "/approve").with(csrf()), bob);
        call(409, post("/api/listings/" + bobListing + "/publish").with(csrf()), bob, Map.of("tourId", aliceTour));
        call(404, post("/api/media/jobs").with(csrf()), bob,
                Map.of("contentType", "video/mp4", "sizeBytes", 10, "listingId", aliceListing));
        assertThat(call(200, get("/api/listings/mine"), bob)).hasSize(1);
        assertThat(jdbc.queryForObject("SELECT review_status FROM listing_tours WHERE id = ?", String.class, aliceTour))
                .isEqualTo("PENDING");

        call(401, get("/api/listings/mine"), null);
        // 세션 없는 상태 변경 요청은 CSRF 검사가 먼저 실패한다.
        call(403, post("/api/listings"), null, Map.of("title", "익명"));
    }

    @Test
    void adminHidesAListingAndOnlyAnAdminRestoresIt() throws Exception {
        var owner = session(member("USER"));
        var admin = session(member("ADMIN"));
        String listing = createListing(owner, "숨길 매물");
        call(200, patch("/api/listings/" + listing).with(csrf()), owner, COMPLETE_FIELDS);
        String tour = jdbc.queryForObject("SELECT id FROM listing_tours WHERE job_id = ?", String.class,
                finishJob(owner, listing));
        call(200, post("/api/listings/" + listing + "/tours/" + tour + "/approve").with(csrf()), owner);
        call(200, post("/api/listings/" + listing + "/publish").with(csrf()), owner, Map.of("tourId", tour));

        call(403, post("/api/admin/listings/" + listing + "/hide").with(csrf()), owner, HIDE);
        JsonNode hidden = call(200, post("/api/admin/listings/" + listing + "/hide").with(csrf()), admin, HIDE);
        assertThat(hidden.path("status").asString()).isEqualTo("HIDDEN");
        assertThat(hidden.has("address")).isFalse();
        call(200, post("/api/admin/listings/" + listing + "/hide").with(csrf()), admin, HIDE);
        call(404, post("/api/admin/listings/" + UUID.randomUUID() + "/hide").with(csrf()), admin, HIDE);
        call(404, get("/api/public/listings/" + listing), null);
        call(404, post("/api/public/listings/" + listing + "/tour"), null);

        call(409, patch("/api/listings/" + listing).with(csrf()), owner, Map.of("title", "다시"));
        call(409, post("/api/listings/" + listing + "/publish").with(csrf()), owner, Map.of("tourId", tour));
        call(409, post("/api/listings/" + listing + "/unpublish").with(csrf()), owner);
        call(409, post("/api/listings/" + listing + "/tours/" + tour + "/reject").with(csrf()), owner);
        call(409, post("/api/media/jobs").with(csrf()), owner,
                Map.of("contentType", "video/mp4", "sizeBytes", 10, "listingId", listing));
        assertThat(call(200, get("/api/listings/" + listing), owner).path("publishedTourId").isNull()).isTrue();

        call(409, post("/api/admin/listings/" + createListing(owner, "숨기지 않은 매물") + "/unhide").with(csrf()), admin);
        assertThat(call(200, post("/api/admin/listings/" + listing + "/unhide").with(csrf()), admin)
                .path("status").asString()).isEqualTo("DRAFT");
    }

    @Test
    void adminListsPublishedAndHiddenListingsAndRecordsTheHideReason() throws Exception {
        UUID ownerId = member("USER"), adminId = member("ADMIN");
        var owner = session(ownerId);
        var admin = session(adminId);
        String published = publishedListing(owner, 37.4, 127.4);
        String hidden = publishedListing(owner, 37.41, 127.41);
        String draft = createListing(owner, "작성 중인 매물");

        call(400, post("/api/admin/listings/" + hidden + "/hide").with(csrf()), admin, Map.of("reason", "  "));
        call(400, post("/api/admin/listings/" + hidden + "/hide").with(csrf()), admin, Map.of());
        call(400, post("/api/admin/listings/" + hidden + "/hide").with(csrf()), admin);
        call(400, post("/api/admin/listings/" + hidden + "/hide").with(csrf()), admin, Map.of("reason", "가".repeat(501)));
        JsonNode hiddenView = call(200, post("/api/admin/listings/" + hidden + "/hide").with(csrf()), admin,
                Map.of("reason", "  사진과 3D 투어가 다른 집입니다 "));
        assertThat(hiddenView.path("status").asString()).isEqualTo("HIDDEN");
        assertThat(hiddenView.path("hiddenReason").asString()).isEqualTo("사진과 3D 투어가 다른 집입니다");
        assertThat(hiddenView.path("hiddenBy").asString()).isEqualTo(adminId.toString());
        assertThat(hiddenView.path("hiddenAt").isNull()).isFalse();
        assertThat(hiddenView.has("publishedTourId")).isFalse();
        // 같은 사유로 다시 보내면(응답 유실 뒤 재시도) 현재 값을 돌려주고, 다른 사유는 기존 기록을 덮지 않고 거부한다.
        assertThat(call(200, post("/api/admin/listings/" + hidden + "/hide").with(csrf()), admin,
                Map.of("reason", "사진과 3D 투어가 다른 집입니다")).path("hiddenAt").asString())
                .isEqualTo(hiddenView.path("hiddenAt").asString());
        call(409, post("/api/admin/listings/" + hidden + "/hide").with(csrf()), admin, Map.of("reason", "다른 사유"));
        // 사유는 문자열만 받고, 글자 방향을 바꾸는 서식 문자·제어 문자는 거부한다. 줄바꿈은 허용한다.
        call(400, post("/api/admin/listings/" + published + "/hide").with(csrf()), admin, Map.of("reason", 123));
        call(400, post("/api/admin/listings/" + published + "/hide").with(csrf()), admin, Map.of("reason", "가\u202E나"));
        call(400, post("/api/admin/listings/" + published + "/hide").with(csrf()), admin, Map.of("reason", "가\u0007나"));

        // 등록자는 사유와 시각을 보지만 숨긴 관리자는 모른다.
        JsonNode ownerView = call(200, get("/api/listings/" + hidden), owner);
        assertThat(ownerView.path("hiddenReason").asString()).isEqualTo("사진과 3D 투어가 다른 집입니다");
        assertThat(ownerView.path("hiddenAt").asString()).isEqualTo(hiddenView.path("hiddenAt").asString());
        assertThat(ownerView.has("hiddenBy")).isFalse();
        assertThat(call(200, get("/api/listings/" + published), owner).path("hiddenReason").isNull()).isTrue();
        assertThat(call(404, get("/api/public/listings/" + hidden), null).has("hiddenReason")).isFalse();

        JsonNode page = call(200, get("/api/admin/listings"), admin);
        assertThat(page.path("hasMore").asBoolean()).isFalse();
        JsonNode all = page.path("items");
        assertThat(ids(all)).contains(published, hidden).doesNotContain(draft);
        JsonNode row = find(all, published);
        assertThat(row.path("status").asString()).isEqualTo("PUBLISHED");
        assertThat(row.path("ownerId").asString()).isEqualTo(ownerId.toString());
        assertThat(row.path("regionName").asString()).isEqualTo("서울 중구 태평로1가");
        assertThat(row.path("monthlyRentWon").asLong()).isEqualTo(600_000);
        assertThat(row.path("salePriceWon").isNull()).isTrue();
        for (String secret : new String[] {"address", "addressDetail", "buildingName", "latitude", "longitude",
                "approxLatitude", "approxLongitude", "description"}) {
            assertThat(row.has(secret)).as(secret).isFalse();
        }
        assertThat(ids(call(200, get("/api/admin/listings").param("status", "HIDDEN"), admin).path("items")))
                .contains(hidden).doesNotContain(published, draft);
        assertThat(ids(call(200, get("/api/admin/listings").param("status", "PUBLISHED"), admin).path("items")))
                .contains(published).doesNotContain(hidden, draft);
        call(400, get("/api/admin/listings").param("status", "DRAFT"), admin);
        call(400, get("/api/admin/listings").param("status", "DELETED"), admin);
        call(400, get("/api/admin/listings").param("status", "published"), admin);
        call(403, get("/api/admin/listings"), owner);
        call(401, get("/api/admin/listings"), null);

        // 해제하면 기록을 지운다. DB 제약이 숨기지 않은 매물의 기록을 막는다.
        JsonNode restored = call(200, post("/api/admin/listings/" + hidden + "/unhide").with(csrf()), admin);
        assertThat(restored.path("status").asString()).isEqualTo("DRAFT");
        assertThat(restored.path("hiddenReason").isNull()).isTrue();
        assertThat(restored.path("hiddenBy").isNull()).isTrue();
        assertThat(jdbc.queryForMap("SELECT hidden_reason, hidden_by, hidden_at FROM listings WHERE id = ?", hidden)
                .values()).hasSize(3).containsOnlyNulls();
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> jdbc.update(
                "UPDATE listings SET hidden_reason = '사유' WHERE id = ?", draft))
                .isInstanceOf(org.springframework.dao.DataIntegrityViolationException.class);
        // 500자 사유와 줄바꿈은 받는다.
        assertThat(call(200, post("/api/admin/listings/" + draft + "/hide").with(csrf()), admin,
                Map.of("reason", "가".repeat(499) + "\n")).path("hiddenReason").asString()).hasSize(499);
        assertThat(call(200, post("/api/admin/listings/" + published + "/hide").with(csrf()), admin,
                Map.of("reason", "첫 줄\n둘째 줄")).path("hiddenReason").asString()).isEqualTo("첫 줄\n둘째 줄");

        // V11 이전에 숨겨 기록이 없는 매물은 숨김 요청으로 기록을 채운다.
        String legacy = createListing(owner, "예전에 숨긴 매물");
        jdbc.update("UPDATE listings SET status = 'HIDDEN' WHERE id = ?", legacy);
        assertThat(call(200, get("/api/listings/" + legacy), owner).path("hiddenReason").isNull()).isTrue();
        assertThat(call(200, post("/api/admin/listings/" + legacy + "/hide").with(csrf()), admin,
                Map.of("reason", "기록 보완")).path("hiddenBy").asString()).isEqualTo(adminId.toString());
    }

    @Test
    void hidingKeepsTheFirstAdminsRecordAndOwnersCannotTouchIt() throws Exception {
        UUID ownerId = member("USER"), firstId = member("ADMIN");
        var owner = session(ownerId);
        var first = session(firstId);
        var second = session(member("ADMIN"));
        String listing = publishedListing(owner, 37.42, 127.42);

        call(403, post("/api/admin/listings/" + listing + "/hide").with(csrf()), owner, HIDE);
        JsonNode hidden = call(200, post("/api/admin/listings/" + listing + "/hide").with(csrf()), first,
                Map.of("reason", "탭\t포함\r\n둘째 줄"));
        assertThat(hidden.path("hiddenReason").asString()).isEqualTo("탭\t포함\n둘째 줄");
        assertThat(hidden.path("hiddenAt").asString()).isEqualTo(hidden.path("updatedAt").asString());
        // 다른 관리자가 같은 사유로 다시 보내도 처음 관리자의 기록이 남고, 다른 사유는 거부한다.
        assertThat(call(200, post("/api/admin/listings/" + listing + "/hide").with(csrf()), second,
                Map.of("reason", "탭\t포함\n둘째 줄")).path("hiddenBy").asString()).isEqualTo(firstId.toString());
        call(409, post("/api/admin/listings/" + listing + "/hide").with(csrf()), second, HIDE);

        // 등록자는 숨김 기록을 고칠 수 없고 숨김도 풀 수 없다. 내 매물 목록에도 사유가 보인다.
        call(409, patch("/api/listings/" + listing).with(csrf()), owner, Map.of("title", "고침"));
        call(403, post("/api/admin/listings/" + listing + "/unhide").with(csrf()), owner);
        JsonNode mine = find(call(200, get("/api/listings/mine"), owner), listing);
        assertThat(mine.path("hiddenReason").asString()).isEqualTo("탭\t포함\n둘째 줄");
        assertThat(mine.has("hiddenBy")).isFalse();

        // 기록이 없는 예전 숨김 매물도 풀 수 있다.
        String legacy = createListing(owner, "기록 없는 숨김");
        // 숨김 기록은 등록자가 보낼 수 있는 필드가 아니다.
        for (String field : new String[] {"hiddenReason", "hiddenAt", "hiddenBy"}) {
            call(400, patch("/api/listings/" + legacy).with(csrf()), owner, Map.of(field, "지움"));
        }
        jdbc.update("UPDATE listings SET status = 'HIDDEN' WHERE id = ?", legacy);
        assertThat(call(200, post("/api/admin/listings/" + legacy + "/unhide").with(csrf()), first)
                .path("status").asString()).isEqualTo("DRAFT");

        // 지운 매물은 관리자 목록에 없고 숨김·해제 모두 404다.
        call(204, delete("/api/listings/" + legacy).with(csrf()), owner);
        assertThat(ids(call(200, get("/api/admin/listings"), first).path("items"))).doesNotContain(legacy);
        call(404, post("/api/admin/listings/" + legacy + "/hide").with(csrf()), first, HIDE);
        call(404, post("/api/admin/listings/" + legacy + "/unhide").with(csrf()), first);

        // 거래 유형을 바꾸면 관리자에게도 그 유형의 가격만 보인다.
        String sale = publishedListing(owner, 37.43, 127.43);
        call(200, patch("/api/listings/" + sale).with(csrf()), owner,
                Map.of("transactionType", "SALE", "salePriceWon", 300_000_000));
        JsonNode saleRow = find(call(200, get("/api/admin/listings").param("status", "PUBLISHED"), first).path("items"), sale);
        assertThat(saleRow.path("salePriceWon").asLong()).isEqualTo(300_000_000L);
        assertThat(saleRow.path("depositWon").isNull()).isTrue();
        assertThat(saleRow.path("monthlyRentWon").isNull()).isTrue();

        var response = mvc.perform(get("/api/admin/listings").contextPath("/api").session(first)).andReturn().getResponse();
        assertThat(response.getHeader("Cache-Control")).isEqualTo("no-store");
    }

    @Test
    void adminListStopsAtTwoHundredNewestFirst() throws Exception {
        UUID ownerId = member("USER");
        var admin = session(member("ADMIN"));
        java.util.List<String> bulk = new java.util.ArrayList<>();
        try {
            // 같은 초에 수정된 매물이 생기도록 두 개씩 같은 updated_at을 준다(오래된 시각이라 다른 테스트 매물보다 뒤).
            for (int i = 0; i < 201; i++) {
                String id = UUID.randomUUID().toString();
                bulk.add(id);
                jdbc.update("INSERT INTO listings (id, owner_id, status, title, created_at, updated_at)"
                        + " VALUES (?, ?, 'HIDDEN', '대량 매물', 0, ?)", id, ownerId.toString(), i / 2);
            }
            JsonNode page = call(200, get("/api/admin/listings").param("status", "HIDDEN"), admin);
            JsonNode items = page.path("items");
            assertThat(items).hasSize(200);
            assertThat(page.path("hasMore").asBoolean()).isTrue();
            for (int i = 1; i < items.size(); i++) {
                java.time.Instant before = java.time.Instant.parse(items.get(i - 1).path("updatedAt").asString());
                java.time.Instant after = java.time.Instant.parse(items.get(i).path("updatedAt").asString());
                assertThat(after).isBeforeOrEqualTo(before);
                if (after.equals(before)) {
                    assertThat(items.get(i).path("listingId").asString())
                            .isLessThan(items.get(i - 1).path("listingId").asString());
                }
            }
        } finally {
            for (String id : bulk) jdbc.update("DELETE FROM listings WHERE id = ?", id);
        }
    }

    private static java.util.List<String> ids(JsonNode rows) {
        java.util.List<String> ids = new java.util.ArrayList<>();
        rows.forEach(row -> ids.add(row.path("listingId").asString()));
        return ids;
    }

    private static JsonNode find(JsonNode rows, String listingId) {
        for (JsonNode row : rows) if (row.path("listingId").asString().equals(listingId)) return row;
        throw new AssertionError("Missing " + listingId);
    }

    @Test
    void mapAreaUsesOnlyTheApproximateGridCell() throws Exception {
        var owner = session(member("USER"));
        // 같은 0.01° 칸(37.25~37.26, 127.25~127.26) 안의 서로 다른 정확한 좌표.
        String north = publishedListing(owner, 37.259, 127.251);
        String south = publishedListing(owner, 37.251, 127.259);

        JsonNode cell = call(200, get("/api/public/listings").param("bbox", "127.254,37.254,127.256,37.256"), null);
        assertThat(cell).extracting(node -> node.path("listingId").asString()).contains(north, south);
        // 정확한 좌표만 포함하고 칸 중심은 포함하지 않는 범위에서는 어느 매물도 나오지 않는다.
        JsonNode exactOnly = call(200, get("/api/public/listings").param("bbox", "127.2585,37.2505,127.2595,37.2515"), null);
        assertThat(exactOnly).extracting(node -> node.path("listingId").asString()).doesNotContain(north, south);

        call(400, get("/api/public/listings"), null);
        call(400, get("/api/public/listings").param("bbox", "1,2,3"), null);
        call(400, get("/api/public/listings").param("bbox", "a,b,c,d"), null);
        call(400, get("/api/public/listings").param("bbox", "127.3,37.2,127.2,37.3"), null);
        call(400, get("/api/public/listings").param("bbox", "-181,0,0,1"), null);
        // 지수 표기는 SQL 파라미터 변환 때 거대한 문자열을 만들 수 있어 거부한다.
        call(400, get("/api/public/listings").param("bbox", "0,0,1e-500000000,1"), null);
        call(400, get("/api/public/listings").param("bbox", "0e500000000,0,1,1"), null);
    }

    @Test
    void approximateCoordinatesUseTheCellCenterForNegativeValues() {
        assertThat(Listings.approximate(new BigDecimal("-37.1234"), 90)).isEqualByComparingTo("-37.125");
        assertThat(Listings.approximate(new BigDecimal("37.1299"), 90)).isEqualByComparingTo("37.125");
        assertThat(Listings.approximate(new BigDecimal("37.13"), 90)).isEqualByComparingTo("37.135");
        // 경계값은 마지막 칸에 넣어 방문자 bbox 허용 범위를 벗어나지 않게 한다.
        assertThat(Listings.approximate(new BigDecimal("90"), 90)).isEqualByComparingTo("89.995");
        assertThat(Listings.approximate(new BigDecimal("180"), 180)).isEqualByComparingTo("179.995");
        assertThat(Listings.approximate(new BigDecimal("-90"), 90)).isEqualByComparingTo("-89.995");
    }

    @Test
    void patchRejectsUnknownOrImmutableFieldsAndKeepsPublishedFields() throws Exception {
        var owner = session(member("USER"));
        String listing = createListing(owner, "검증 매물");
        call(400, patch("/api/listings/" + listing).with(csrf()), owner, Map.of("status", "PUBLISHED"));
        call(400, patch("/api/listings/" + listing).with(csrf()), owner, Map.of("ownerId", UUID.randomUUID()));
        call(400, patch("/api/listings/" + listing).with(csrf()), owner, Map.of("latitude", 37.5));
        call(400, patch("/api/listings/" + listing).with(csrf()), owner, Map.of("latitude", 91, "longitude", 0));
        call(400, patch("/api/listings/" + listing).with(csrf()), owner, Map.of("depositWon", -1));
        call(400, patch("/api/listings/" + listing).with(csrf()), owner, Map.of("depositWon", 1.5));
        call(400, patch("/api/listings/" + listing).with(csrf()), owner, Map.of("transactionType", "CASTLE"));
        // 결정 0011 이후 roomType은 수정할 수 없는 필드다.
        call(400, patch("/api/listings/" + listing).with(csrf()), owner, Map.of("roomType", "ONE_ROOM"));
        call(400, patch("/api/listings/" + listing).with(csrf()), owner, Map.of("title", " "));
        call(400, post("/api/listings").with(csrf()), owner, Map.of());
        call(400, patch("/api/listings/" + listing).with(csrf()), owner, Map.of("propertyType", Map.of()));
        call(400, patch("/api/listings/" + listing).with(csrf()), owner, Map.of("propertyType", java.util.List.of()));
        call(400, patch("/api/listings/" + listing).with(csrf()), owner, "{\"areaM2\": 1e500}");
        call(400, patch("/api/listings/" + listing).with(csrf()), owner, "{\"latitude\": 1e500, \"longitude\": 0}");
        call(400, patch("/api/listings/" + listing).with(csrf()), owner, Map.of("title", "가".repeat(101)));
        // 앞뒤 공백을 뺀 길이로 검사한다.
        call(200, patch("/api/listings/" + listing).with(csrf()), owner, Map.of("title", " " + "가".repeat(100) + " "));
        // 필수 정보가 비어 있으면 승인된 투어가 있어도 공개할 수 없다.
        String tour = jdbc.queryForObject("SELECT id FROM listing_tours WHERE job_id = ?", String.class,
                finishJob(owner, listing));
        call(200, post("/api/listings/" + listing + "/tours/" + tour + "/approve").with(csrf()), owner);
        call(409, post("/api/listings/" + listing + "/publish").with(csrf()), owner, Map.of("tourId", tour));

        String published = publishedListing(owner, 37.5, 127.0);
        Map<String, Object> clearAddress = new java.util.HashMap<>();
        clearAddress.put("address", null);
        call(409, patch("/api/listings/" + published).with(csrf()), owner, clearAddress);
        // 공개 중인 매물도 필수 필드를 유지하면 수정할 수 있고, 근사 좌표가 함께 바뀐다.
        call(200, patch("/api/listings/" + published).with(csrf()), owner, Map.of("latitude", 37.512, "longitude", 127.0));
        assertThat(jdbc.queryForObject("SELECT approx_latitude FROM listings WHERE id = ?", BigDecimal.class, published))
                .isEqualByComparingTo("37.515");
    }

    @Test
    void ownerEditsDetailsAndVisitorsSeeThemWithoutPrivateLocation() throws Exception {
        var owner = session(member("USER"));
        String listing = publishedListing(owner, 37.5, 127.0);
        Map<String, Object> details = new java.util.HashMap<>();
        details.put("propertyType", "OFFICETEL");
        details.put("roomStructure", "SEPARATED_ONE_ROOM");
        details.put("addressDetail", "101동 1203호");
        details.put("buildingName", "시청 오피스텔");
        details.put("maintenanceFeeWon", 0);
        details.put("maintenanceIncluded", java.util.List.of("WATER", "INTERNET"));
        details.put("options", java.util.List.of("WASHER", "AIR_CONDITIONER", "BED"));
        details.put("floor", -1);
        details.put("totalFloors", 15);
        details.put("roomCount", 1);
        details.put("bathroomCount", 1);
        details.put("direction", "S");
        details.put("directionBasis", "MAIN_ROOM");
        details.put("approvalDate", "2015-03-02");
        details.put("parkingAvailable", false);
        details.put("heatingType", "INDIVIDUAL");
        details.put("moveInType", "DATE");
        details.put("moveInDate", "2027-01-15");
        details.put("minContractMonths", 12);
        details.put("petsAllowed", true);
        details.put("supplyAreaM2", 33.06);
        JsonNode edited = call(200, patch("/api/listings/" + listing).with(csrf()), owner, details);
        assertThat(edited.path("options")).extracting(JsonNode::asString)
                .containsExactly("AIR_CONDITIONER", "BED", "WASHER");
        assertThat(edited.path("maintenanceFeeWon").asLong()).isZero();
        assertThat(edited.path("parkingAvailable").asBoolean(true)).isFalse();
        // 입력하지 않은 항목은 미확인(null)으로 남는다.
        assertThat(edited.path("moveInRegistration").isNull()).isTrue();
        assertThat(edited.path("addressDetail").asString()).isEqualTo("101동 1203호");

        JsonNode visitor = call(200, get("/api/public/listings/" + listing), null);
        assertThat(visitor.path("floor").asInt()).isEqualTo(-1);
        assertThat(visitor.path("transactionType").asString()).isEqualTo("MONTHLY");
        assertThat(visitor.path("maintenanceIncluded")).extracting(JsonNode::asString).containsExactly("INTERNET", "WATER");
        assertThat(visitor.path("approvalYear").asInt()).isEqualTo(2015);
        assertThat(visitor.path("roomCount").asInt()).isEqualTo(1);
        for (String hidden : java.util.List.of("address", "addressDetail", "buildingName", "latitude", "longitude",
                "approvalDate", "summary")) {
            assertThat(visitor.has(hidden)).as(hidden).isFalse();
        }
        JsonNode area = call(200, get("/api/public/listings?bbox=126.9,37.4,127.1,37.6"), null);
        JsonNode summary = java.util.stream.StreamSupport.stream(area.spliterator(), false)
                .filter(node -> node.path("listingId").asString().equals(listing)).findFirst().orElseThrow();
        assertThat(summary.path("propertyType").asString()).isEqualTo("OFFICETEL");
        assertThat(summary.has("options")).isFalse();

        // 다른 입주 시기로 바꾸면 날짜를 지우고, 배열은 통째로 바뀐다(null은 빈 배열).
        Map<String, Object> change = new java.util.HashMap<>();
        change.put("moveInType", "IMMEDIATE");
        change.put("options", null);
        JsonNode changed = call(200, patch("/api/listings/" + listing).with(csrf()), owner, change);
        assertThat(changed.path("moveInDate").isNull()).isTrue();
        assertThat(changed.path("options")).isEmpty();
        assertThat(changed.path("maintenanceIncluded")).hasSize(2);
    }

    @Test
    void detailFieldsRejectInvalidValues() throws Exception {
        var owner = session(member("USER"));
        String listing = createListing(owner, "검증 매물");
        String path = "/api/listings/" + listing;
        call(400, patch(path).with(csrf()), owner, Map.of("options", java.util.List.of("JACUZZI")));
        call(400, patch(path).with(csrf()), owner, Map.of("options", java.util.List.of("BED", "BED")));
        call(400, patch(path).with(csrf()), owner, Map.of("options", "BED"));
        call(400, patch(path).with(csrf()), owner, Map.of("maintenanceIncluded", java.util.List.of("BED")));
        call(400, patch(path).with(csrf()), owner, Map.of("floor", 5, "totalFloors", 3));
        call(400, patch(path).with(csrf()), owner, Map.of("floor", 201));
        call(400, patch(path).with(csrf()), owner, Map.of("roomCount", 1.5));
        call(400, patch(path).with(csrf()), owner, Map.of("minContractMonths", 0));
        call(400, patch(path).with(csrf()), owner, Map.of("approvalDate", "2015-02-30"));
        call(400, patch(path).with(csrf()), owner, Map.of("approvalDate", "20150302"));
        call(400, patch(path).with(csrf()), owner, Map.of("approvalDate", "0000-01-01"));
        call(400, patch(path).with(csrf()), owner, Map.of("parkingAvailable", "yes"));
        call(400, patch(path).with(csrf()), owner, Map.of("moveInType", "DATE"));
        call(400, patch(path).with(csrf()), owner, Map.of("direction", "NORTH"));
        call(400, patch(path).with(csrf()), owner, Map.of("addressDetail", "가".repeat(101)));
        // 0과 false는 실제 값으로 저장된다.
        JsonNode zero = call(200, patch(path).with(csrf()), owner, Map.of("bathroomCount", 0, "petsAllowed", false));
        assertThat(zero.path("bathroomCount").isNull()).isFalse();
        assertThat(zero.path("bathroomCount").asInt(-1)).isZero();
    }

    @Test
    void publicationNeedsThePriceOfTheTransactionType() throws Exception {
        var owner = session(member("USER"));
        String listing = publishedListing(owner, 37.5, 127.0);
        String path = "/api/listings/" + listing;
        // 매매로 바꾸려면 매매가가 있어야 공개 상태를 유지할 수 있다.
        call(409, patch(path).with(csrf()), owner, Map.of("transactionType", "SALE"));
        call(409, patch(path).with(csrf()), owner, Map.of("transactionType", "SALE", "salePriceWon", 0));
        JsonNode sale = call(200, patch(path).with(csrf()), owner, Map.of("transactionType", "SALE",
                "salePriceWon", 350_000_000L));
        assertThat(sale.path("status").asString()).isEqualTo("PUBLISHED");
        // 등록자에게는 저장된 보증금·월세가 남지만 방문자에게는 매매가만 보인다.
        assertThat(sale.path("monthlyRentWon").asLong()).isEqualTo(600_000L);
        JsonNode visitorSale = call(200, get("/api/public/listings/" + listing), null);
        assertThat(visitorSale.path("salePriceWon").asLong()).isEqualTo(350_000_000L);
        assertThat(visitorSale.path("depositWon").isNull()).isTrue();
        assertThat(visitorSale.path("monthlyRentWon").isNull()).isTrue();
        Map<String, Object> clearType = new java.util.HashMap<>();
        clearType.put("transactionType", null);
        call(409, patch(path).with(csrf()), owner, clearType);
        // 전세는 보증금만 있으면 된다.
        Map<String, Object> jeonse = new java.util.HashMap<>();
        jeonse.put("transactionType", "JEONSE");
        jeonse.put("monthlyRentWon", null);
        call(200, patch(path).with(csrf()), owner, jeonse);
    }

    @Test
    void ownerUploadsOrdersAndDeletesPhotosAndVisitorsGetReadUrls() throws Exception {
        var owner = session(member("USER"));
        String listing = publishedListing(owner, 37.5, 127.0);
        String photos = "/api/listings/" + listing + "/photos";
        call(400, post(photos).with(csrf()), owner, Map.of("contentType", "image/png", "sizeBytes", 10));
        call(400, post(photos).with(csrf()), owner, Map.of("contentType", "image/jpeg", "sizeBytes", 5 * 1024 * 1024 + 1));
        String first = uploadPhoto(owner, listing, 100);
        String second = uploadPhoto(owner, listing, 200);
        // 올리지 않은 사진의 완료는 409이고 UPLOADING으로 남는다.
        JsonNode pending = call(200, post(photos).with(csrf()), owner, Map.of("contentType", "image/webp", "sizeBytes", 50));
        String pendingId = pending.path("photoId").asString();
        call(409, post(photos + "/" + pendingId + "/complete").with(csrf()), owner);
        // 크기가 다르면 409다.
        JsonNode wrong = call(200, post(photos).with(csrf()), owner, Map.of("contentType", "image/jpeg", "sizeBytes", 70));
        storage.put(wrong.path("transfer").path("url").asString(), 71);
        call(409, post(photos + "/" + wrong.path("photoId").asString() + "/complete").with(csrf()), owner);

        JsonNode list = call(200, get(photos), owner);
        assertThat(list).extracting(node -> node.path("photoId").asString())
                .startsWith(first, second);
        assertThat(list.get(0).path("position").asInt()).isZero();
        assertThat(list.get(2).path("status").asString()).isEqualTo("UPLOADING");
        assertThat(list.get(2).path("position").isNull()).isTrue();
        assertThat(list.get(2).path("transfer").isNull()).isTrue();
        assertThat(list.get(0).has("objectKey")).isFalse();

        call(400, put(photos + "/order").with(csrf()), owner, Map.of("photoIds", java.util.List.of(first)));
        call(400, put(photos + "/order").with(csrf()), owner, Map.of("photoIds", java.util.List.of(first, first)));
        call(204, put(photos + "/order").with(csrf()), owner, Map.of("photoIds", java.util.List.of(second, first)));

        JsonNode visitor = call(200, get("/api/public/listings/" + listing), null);
        assertThat(visitor.path("photos")).extracting(node -> node.path("photoId").asString())
                .containsExactly(second, first);
        assertThat(visitor.path("photos").get(0).path("transfer").path("method").asString()).isEqualTo("GET");

        // 한도(10장)는 UPLOADING도 센다. 지금 4장이다.
        for (int i = 0; i < 6; i++) call(200, post(photos).with(csrf()), owner, Map.of("contentType", "image/jpeg", "sizeBytes", 10));
        call(409, post(photos).with(csrf()), owner, Map.of("contentType", "image/jpeg", "sizeBytes", 10));

        // 객체 삭제가 실패하면 502이고 행은 남아 다시 지울 수 있다.
        storage.failDeletes(true);
        call(502, delete(photos + "/" + second).with(csrf()), owner);
        storage.failDeletes(false);
        call(204, delete(photos + "/" + second).with(csrf()), owner);
        assertThat(storage.hasObject("photos/" + listing + "/" + second + ".jpg")).isFalse();
        // UPLOADING 사진은 쓰기 권한도 함께 회수한다.
        call(204, delete(photos + "/" + pendingId).with(csrf()), owner);
        assertThat(storage.hasGrant("photos/" + listing + "/" + pendingId, "WRITE")).isFalse();
        JsonNode after = call(200, get(photos), owner);
        assertThat(after.get(0).path("photoId").asString()).isEqualTo(first);
        assertThat(after.get(0).path("position").asInt()).isZero();
    }

    @Test
    void visitorPhotoUrlsAreRevokedWhenTheListingIsHiddenDuringIssuance() throws Exception {
        var owner = session(member("USER"));
        String listing = publishedListing(owner, 37.5, 127.0);
        uploadPhoto(owner, listing, 10);
        uploadPhoto(owner, listing, 20);
        // 등록자 완료 응답의 읽기 URL은 만료로 끝나므로, 방문자 요청 전후의 권한 수를 비교한다.
        long before = storage.countGrants("photos/" + listing, "READ");
        storage.afterGrant(() -> jdbc.update("UPDATE listings SET status = 'HIDDEN', published_tour_id = NULL WHERE id = ?",
                listing));
        call(404, get("/api/public/listings/" + listing), null);
        assertThat(storage.countGrants("photos/" + listing, "READ")).isEqualTo(before);
    }

    @Test
    void photoUploadGrantIsRevokedWhenTheListingIsHiddenWhileIssuing() throws Exception {
        var owner = session(member("USER"));
        String listing = createListing(owner, "업로드 중 숨김");
        storage.afterGrant(() -> jdbc.update("UPDATE listings SET status = 'HIDDEN' WHERE id = ?", listing));
        call(409, post("/api/listings/" + listing + "/photos").with(csrf()), owner,
                Map.of("contentType", "image/jpeg", "sizeBytes", 10));
        assertThat(storage.hasGrant("photos/" + listing, "WRITE")).isFalse();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM listing_photos WHERE listing_id = ?", Integer.class, listing)).isZero();
    }

    @Test
    void ownerDeletesOnlyDraftListingsAndDeletedListingsDisappear() throws Exception {
        var owner = session(member("USER"));
        String published = publishedListing(owner, 37.5, 127.0);
        call(409, delete("/api/listings/" + published).with(csrf()), owner);

        String listing = createListing(owner, "지울 매물");
        String photo = uploadPhoto(owner, listing, 10);
        String kept = uploadPhoto(owner, listing, 20);
        // 사진 하나의 정리가 실패해도 삭제는 끝나고, 실패한 사진만 남는다.
        storage.failDeletes(true);
        call(204, delete("/api/listings/" + listing).with(csrf()), owner);
        storage.failDeletes(false);
        assertThat(jdbc.queryForObject("SELECT status FROM listings WHERE id = ?", String.class, listing)).isEqualTo("DELETED");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM listing_photos WHERE listing_id = ?", Integer.class, listing))
                .isEqualTo(2);
        assertThat(storage.hasObject("photos/" + listing + "/" + photo + ".jpg")).isTrue();
        assertThat(kept).isNotNull();

        call(404, get("/api/listings/" + listing), owner);
        call(404, delete("/api/listings/" + listing).with(csrf()), owner);
        call(404, get("/api/listings/" + listing + "/photos"), owner);
        call(404, post("/api/media/jobs").with(csrf()), owner,
                Map.of("contentType", "video/mp4", "sizeBytes", 100, "listingId", listing));
        JsonNode mine = call(200, get("/api/listings/mine"), owner);
        assertThat(mine).extracting(node -> node.path("listingId").asString()).doesNotContain(listing);
        var admin = session(member("ADMIN"));
        call(404, post("/api/admin/listings/" + listing + "/hide").with(csrf()), admin, HIDE);

        // 정리가 성공하면 사진 행과 객체가 함께 지워진다.
        String clean = createListing(owner, "깨끗이 지울 매물");
        String cleanPhoto = uploadPhoto(owner, clean, 10);
        call(204, delete("/api/listings/" + clean).with(csrf()), owner);
        assertThat(storage.hasObject("photos/" + clean + "/" + cleanPhoto + ".jpg")).isFalse();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM listing_photos WHERE listing_id = ?", Integer.class, clean)).isZero();
    }

    private String uploadPhoto(MockHttpSession owner, String listing, long bytes) throws Exception {
        String photos = "/api/listings/" + listing + "/photos";
        JsonNode started = call(200, post(photos).with(csrf()), owner, Map.of("contentType", "image/jpeg", "sizeBytes", bytes));
        storage.put(started.path("transfer").path("url").asString(), bytes);
        String photoId = started.path("photoId").asString();
        JsonNode ready = call(200, post(photos + "/" + photoId + "/complete").with(csrf()), owner);
        assertThat(ready.path("status").asString()).isEqualTo("READY");
        assertThat(storage.hasGrant("photos/" + listing + "/" + photoId, "WRITE")).isFalse();
        return photoId;
    }

    @Test
    void workerAttachesAnOptionalCollisionFileThatPreviewAndToursReturn() throws Exception {
        var owner = session(member("USER"));
        String listing = createListing(owner, "충돌 파일 매물");
        String job = startClaimedJob(owner, listing);
        String workerJob = "/api/internal/media/jobs/" + job;
        String lease = jdbc.queryForObject("SELECT lease_id FROM media_jobs WHERE id = ?", String.class, job).trim();
        // 결과 업로드 권한 전에는 충돌 파일을 받을 수 없다.
        worker(409, workerJob + "/collision-upload", Map.of("leaseId", lease, "sizeBytes", 30));
        String resultUrl = worker(200, workerJob + "/result-upload", Map.of("leaseId", lease, "sizeBytes", 80))
                .path("url").asString();
        storage.put(resultUrl, 80);
        worker(400, workerJob + "/collision-upload", Map.of("leaseId", lease, "sizeBytes", 64L * 1024 * 1024 + 1));
        String glbUrl = worker(200, workerJob + "/collision-upload", Map.of("leaseId", lease, "sizeBytes", 30))
                .path("url").asString();
        assertThat(storage.permission(glbUrl).key()).endsWith("/room.collision.glb")
                .startsWith(storage.permission(resultUrl).key().replace("room.ply", ""));
        // 크기가 다르면 완료할 수 없고 상태도 그대로다.
        storage.put(glbUrl, 31);
        worker(409, workerJob + "/result-complete", Map.of("leaseId", lease));
        glbUrl = worker(200, workerJob + "/collision-upload", Map.of("leaseId", lease, "sizeBytes", 30)).path("url").asString();
        storage.put(glbUrl, 30);
        String metadataUrl = worker(200, workerJob + "/metadata-upload", Map.of("leaseId", lease, "sizeBytes", 256))
                .path("url").asString();
        storage.put(metadataUrl, 256);
        worker(200, workerJob + "/result-complete", Map.of("leaseId", lease));
        assertThat(storage.hasGrant("outputs/" + job, "WRITE")).isFalse();

        JsonNode preview = call(200, post("/api/media/jobs/" + job + "/preview").with(csrf()), owner);
        assertThat(preview.path("method").asString()).isEqualTo("GET");
        assertThat(preview.path("sizeBytes").asLong()).isEqualTo(80);
        assertThat(preview.path("collision").path("sizeBytes").asLong()).isEqualTo(30);
        assertThat(preview.path("metadata").path("sizeBytes").asLong()).isEqualTo(256);
        assertThat(storage.permission(preview.path("metadata").path("url").asString()).key()).endsWith("room.meta.json");
        assertThat(preview.path("metadata").path("expiresAt")).isEqualTo(preview.path("expiresAt"));
        assertThat(storage.permission(preview.path("collision").path("url").asString()).key()).endsWith("room.collision.glb");

        String tour = jdbc.queryForObject("SELECT id FROM listing_tours WHERE job_id = ?", String.class, job);
        call(200, post("/api/listings/" + listing + "/tours/" + tour + "/approve").with(csrf()), owner);
        call(200, patch("/api/listings/" + listing).with(csrf()), owner, COMPLETE_FIELDS);
        call(200, post("/api/listings/" + listing + "/publish").with(csrf()), owner, Map.of("tourId", tour));
        JsonNode visitorTour = call(200, post("/api/public/listings/" + listing + "/tour"), null);
        assertThat(visitorTour.path("collision").path("method").asString()).isEqualTo("GET");
        assertThat(visitorTour.path("metadata").path("method").asString()).isEqualTo("GET");
        assertThat(visitorTour.path("metadata").path("expiresAt"))
                .isEqualTo(visitorTour.path("transfer").path("expiresAt"));

        // 공개 투어 발급 중 숨겨지면 PLY·GLB·메타데이터 권한을 모두 회수한다.
        long before = storage.countGrants("outputs/" + job, "READ");
        storage.afterGrant(() -> jdbc.update("UPDATE listings SET status = 'HIDDEN', published_tour_id = NULL WHERE id = ?",
                listing));
        call(404, post("/api/public/listings/" + listing + "/tour"), null);
        assertThat(storage.countGrants("outputs/" + job, "READ")).isEqualTo(before);
    }

    @Test
    void skipCollisionCompletesWithThePlyOnlyAndANewResultClearsTheCollision() throws Exception {
        var owner = session(member("USER"));
        String listing = createListing(owner, "PLY만 완료");
        String job = startClaimedJob(owner, listing);
        String workerJob = "/api/internal/media/jobs/" + job;
        String lease = jdbc.queryForObject("SELECT lease_id FROM media_jobs WHERE id = ?", String.class, job).trim();
        String first = worker(200, workerJob + "/result-upload", Map.of("leaseId", lease, "sizeBytes", 80)).path("url").asString();
        String firstCollisionKey = storage.permission(worker(200, workerJob + "/collision-upload",
                Map.of("leaseId", lease, "sizeBytes", 30)).path("url").asString()).key();
        // 결과를 다시 받으면 키가 바뀌고 이전 충돌 파일 정보와 쓰기 권한이 사라진다.
        String second = worker(200, workerJob + "/result-upload", Map.of("leaseId", lease, "sizeBytes", 90)).path("url").asString();
        assertThat(jdbc.queryForObject("SELECT collision_key FROM media_jobs WHERE id = ?", String.class, job)).isNull();
        assertThat(storage.hasGrant(firstCollisionKey, "WRITE")).isFalse();
        assertThat(first).isNotEqualTo(second);
        worker(200, workerJob + "/collision-upload", Map.of("leaseId", lease, "sizeBytes", 30));
        storage.put(second, 90);
        // GLB를 올리지 못했으면 skipCollision으로 PLY만 확인해 끝낸다.
        worker(409, workerJob + "/result-complete", Map.of("leaseId", lease));
        worker(200, workerJob + "/result-complete", Map.of("leaseId", lease, "skipCollision", true));
        JsonNode preview = call(200, post("/api/media/jobs/" + job + "/preview").with(csrf()), owner);
        assertThat(preview.path("collision").isNull()).isTrue();
        assertThat(storage.hasGrant("outputs/" + job, "WRITE")).isFalse();
    }

    private String startClaimedJob(MockHttpSession owner, String listing) throws Exception {
        JsonNode started = call(200, post("/api/media/jobs").with(csrf()), owner,
                Map.of("contentType", "video/mp4", "sizeBytes", 100, "listingId", listing));
        String job = started.path("jobId").asString();
        storage.put(started.path("transfer").path("url").asString(), 100);
        call(200, post("/api/media/jobs/" + job + "/input-complete").with(csrf()), owner);
        worker(200, "/api/internal/media/jobs/" + job + "/claim", Map.of());
        return job;
    }

    @Test
    void visitorTourIsRevokedWhenTheListingIsHiddenDuringIssuance() throws Exception {
        var owner = session(member("USER"));
        String listing = publishedListing(owner, 37.4, 127.1);
        // 읽기 URL을 발급한 직후 관리자의 숨김이 커밋된 상황을 재현한다.
        storage.afterGrant(() -> jdbc.update(
                "UPDATE listings SET status = 'HIDDEN', published_tour_id = NULL WHERE id = ?", listing));
        var response = mvc.perform(post("/api/public/listings/" + listing + "/tour").contextPath("/api"))
                .andReturn().getResponse();
        assertThat(response.getStatus()).isEqualTo(404);
        assertThat(response.getContentAsString()).doesNotContain("storage.example.test");
        String job = jdbc.queryForObject("SELECT job_id FROM listing_tours WHERE listing_id = ?", String.class, listing);
        assertThat(storage.hasGrant("outputs/" + job + "/", "READ")).isFalse();
    }

    @Test
    void completingTheSameResultTwiceCreatesOneTour() throws Exception {
        var owner = session(member("USER"));
        String listing = createListing(owner, "중복 완료");
        String job = finishJob(owner, listing);
        String lease = jdbc.queryForObject("SELECT lease_id FROM media_jobs WHERE id = ?", String.class, job);
        worker(200, "/api/internal/media/jobs/" + job + "/result-complete", Map.of("leaseId", lease));
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM listing_tours WHERE job_id = ?", Integer.class, job))
                .isOne();
    }

    @Test
    void publishedListingSwitchesVersionsAndHiddenListingsKeepProcessing() throws Exception {
        var owner = session(member("USER"));
        var admin = session(member("ADMIN"));
        String listing = publishedListing(owner, 37.3, 127.3);
        String first = jdbc.queryForObject("SELECT published_tour_id FROM listings WHERE id = ?", String.class, listing);
        String second = jdbc.queryForObject("SELECT id FROM listing_tours WHERE job_id = ?", String.class,
                finishJob(owner, listing));
        call(200, post("/api/listings/" + listing + "/tours/" + second + "/approve").with(csrf()), owner);
        assertThat(call(200, post("/api/listings/" + listing + "/publish").with(csrf()), owner, Map.of("tourId", second))
                .path("publishedTourId").asString()).isEqualTo(second);
        // 공개 버전이 바뀌면 이전 버전은 반려할 수 있다.
        assertThat(call(200, post("/api/listings/" + listing + "/tours/" + first + "/reject").with(csrf()), owner)
                .path("published").asBoolean()).isFalse();
        assertThat(call(200, post("/api/public/listings/" + listing + "/tour"), null).path("tourId").asString())
                .isEqualTo(second);

        // 업로드한 뒤 숨겨져도 진행 중인 작업은 끝나고 투어 버전이 생긴다.
        JsonNode started = call(200, post("/api/media/jobs").with(csrf()), owner,
                Map.of("contentType", "video/mp4", "sizeBytes", 100, "listingId", listing));
        String job = started.path("jobId").asString();
        call(200, post("/api/admin/listings/" + listing + "/hide").with(csrf()), admin, HIDE);
        storage.put(started.path("transfer").path("url").asString(), 100);
        call(200, post("/api/media/jobs/" + job + "/input-complete").with(csrf()), owner);
        String workerJob = "/api/internal/media/jobs/" + job;
        String lease = worker(200, workerJob + "/claim", Map.of()).path("leaseId").asString();
        storage.put(worker(200, workerJob + "/result-upload", Map.of("leaseId", lease, "sizeBytes", 80))
                .path("url").asString(), 80);
        worker(200, workerJob + "/result-complete", Map.of("leaseId", lease));
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM listing_tours WHERE job_id = ?", Integer.class, job)).isOne();
        call(200, post("/api/media/jobs/" + job + "/preview").with(csrf()), owner);

        // 작성 중인 매물도 숨길 수 있고, 작성 중 매물의 공개 해제는 현재 값을 돌려준다.
        String draft = createListing(owner, "작성 중");
        assertThat(call(200, post("/api/listings/" + draft + "/unpublish").with(csrf()), owner)
                .path("status").asString()).isEqualTo("DRAFT");
        assertThat(call(200, post("/api/admin/listings/" + draft + "/hide").with(csrf()), admin, HIDE)
                .path("status").asString()).isEqualTo("HIDDEN");
    }

    private String publishedListing(MockHttpSession owner, double latitude, double longitude) throws Exception {
        String listing = createListing(owner, "공개 매물");
        Map<String, Object> fields = new java.util.HashMap<>(COMPLETE_FIELDS);
        fields.put("latitude", latitude);
        fields.put("longitude", longitude);
        call(200, patch("/api/listings/" + listing).with(csrf()), owner, fields);
        String tour = jdbc.queryForObject("SELECT id FROM listing_tours WHERE job_id = ?", String.class,
                finishJob(owner, listing));
        call(200, post("/api/listings/" + listing + "/tours/" + tour + "/approve").with(csrf()), owner);
        call(200, post("/api/listings/" + listing + "/publish").with(csrf()), owner, Map.of("tourId", tour));
        return listing;
    }

    /** 브라우저 업로드부터 Worker 결과 완료까지 진행해 RESULT_READY 작업을 만든다. */
    private String finishJob(MockHttpSession owner, String listing) throws Exception {
        JsonNode started = call(200, post("/api/media/jobs").with(csrf()), owner,
                Map.of("contentType", "video/mp4", "sizeBytes", 100, "listingId", listing));
        String job = started.path("jobId").asString();
        storage.put(started.path("transfer").path("url").asString(), 100);
        call(200, post("/api/media/jobs/" + job + "/input-complete").with(csrf()), owner);
        String workerJob = "/api/internal/media/jobs/" + job;
        String lease = worker(200, workerJob + "/claim", Map.of()).path("leaseId").asString();
        String resultUrl = worker(200, workerJob + "/result-upload", Map.of("leaseId", lease, "sizeBytes", 80))
                .path("url").asString();
        storage.put(resultUrl, 80);
        worker(200, workerJob + "/result-complete", Map.of("leaseId", lease));
        return job;
    }

    private String createListing(MockHttpSession owner, String title) throws Exception {
        return call(200, post("/api/listings").with(csrf()), owner, Map.of("title", title)).path("listingId").asString();
    }

    private UUID member(String role) {
        UUID id = UUID.randomUUID();
        jdbc.update("INSERT INTO members (id, identity_provider, provider_subject, role) VALUES (?, 'google', ?, ?)",
                id.toString(), id.toString().getBytes(), role);
        return id;
    }

    private static MockHttpSession session(UUID memberId) {
        return TestSessions.member(memberId);
    }

    private JsonNode worker(int status, String path, Object body) throws Exception {
        var response = mvc.perform(post(path).contextPath("/api").header("Authorization", "Bearer " + WORKER_TOKEN)
                .contentType("application/json").content(json.writeValueAsString(body))).andReturn().getResponse();
        assertThat(response.getStatus()).as(path + " " + response.getContentAsString()).isEqualTo(status);
        return json.readTree(response.getContentAsString());
    }

    private JsonNode call(int status, MockHttpServletRequestBuilder request, MockHttpSession session) throws Exception {
        return call(status, request, session, null);
    }

    private JsonNode call(int status, MockHttpServletRequestBuilder request, MockHttpSession session, Object body)
            throws Exception {
        request.contextPath("/api");
        if (session != null) request.session(session);
        if (body != null) request.contentType("application/json")
                .content(body instanceof String raw ? raw : json.writeValueAsString(body));
        var response = mvc.perform(request).andReturn().getResponse();
        assertThat(response.getStatus()).as(response.getContentAsString()).isEqualTo(status);
        String content = response.getContentAsString();
        return content.isEmpty() ? json.nullNode() : json.readTree(content);
    }
}
