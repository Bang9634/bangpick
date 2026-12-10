package io.bangpick.backend.listing;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;

/** V11: 이미 숨긴 매물을 그대로 두고 숨김 기록 열만 추가하는지 확인한다. */
class ListingHiddenMigrationTests {
    @Test
    void existingHiddenListingsKeepTheirStateWithoutARecord() {
        String url = "jdbc:h2:mem:listing_v11_" + UUID.randomUUID().toString().replace("-", "")
                + ";MODE=MySQL;DB_CLOSE_DELAY=-1";
        // H2는 CHECK 제약을 만든 세션이 닫히면 이후 검사에서 오류를 내므로 한 연결을 계속 쓴다.
        var dataSource = new SingleConnectionDataSource(url, "sa", "", true);
        try {
            migrateAndCheck(dataSource);
        } finally {
            dataSource.destroy();
        }
    }

    private static void migrateAndCheck(SingleConnectionDataSource dataSource) {
        Flyway.configure().dataSource(dataSource).target("10").load().migrate();
        JdbcTemplate jdbc = new JdbcTemplate(dataSource);
        String owner = UUID.randomUUID().toString();
        jdbc.update("INSERT INTO members (id, identity_provider, provider_subject, role) VALUES (?, 'google', ?, ?)",
                owner, owner.getBytes(), "USER");
        String hidden = insert(jdbc, owner, "HIDDEN");
        String draft = insert(jdbc, owner, "DRAFT");
        String deleted = insert(jdbc, owner, "DELETED");

        Flyway.configure().dataSource(dataSource).load().migrate();

        for (String id : new String[] {hidden, draft, deleted}) {
            assertThat(jdbc.queryForMap("SELECT hidden_reason, hidden_by, hidden_at FROM listings WHERE id = ?", id)
                    .values()).hasSize(3).containsOnlyNulls();
        }
        assertThat(jdbc.queryForObject("SELECT status FROM listings WHERE id = ?", String.class, hidden))
                .isEqualTo("HIDDEN");
        // 숨긴 매물에만 기록을 둘 수 있고, 기록한 관리자는 회원이어야 한다.
        jdbc.update("UPDATE listings SET hidden_reason = '사유', hidden_by = ?, hidden_at = 1 WHERE id = ?", owner, hidden);
        assertThatThrownBy(() -> jdbc.update("UPDATE listings SET hidden_at = 1 WHERE id = ?", draft))
                .isInstanceOf(DataIntegrityViolationException.class);
        // 세 값이 모두 있어도 숨긴 매물이 아니면 받지 않는다.
        for (String notHidden : new String[] {draft, deleted}) {
            assertThatThrownBy(() -> jdbc.update(
                    "UPDATE listings SET hidden_reason = '사유', hidden_by = ?, hidden_at = 1 WHERE id = ?", owner, notHidden))
                    .isInstanceOf(DataIntegrityViolationException.class);
        }
        // 일부 값만 있는 기록은 받지 않는다.
        assertThatThrownBy(() -> jdbc.update("UPDATE listings SET hidden_reason = NULL WHERE id = ?", hidden))
                .isInstanceOf(DataIntegrityViolationException.class);
        assertThatThrownBy(() -> jdbc.update("UPDATE listings SET hidden_by = ? WHERE id = ?",
                UUID.randomUUID().toString(), hidden)).isInstanceOf(DataIntegrityViolationException.class);
    }

    private static String insert(JdbcTemplate jdbc, String owner, String status) {
        String id = UUID.randomUUID().toString();
        jdbc.update("""
                INSERT INTO listings (id, owner_id, status, title, created_at, updated_at)
                VALUES (?, ?, ?, '매물', 0, 0)
                """, id, owner, status);
        return id;
    }
}
