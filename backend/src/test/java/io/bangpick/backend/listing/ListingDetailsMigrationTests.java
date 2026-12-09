package io.bangpick.backend.listing;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;

/** V8: 기존 방 형태와 "월세 0이면 전세" 추론을 새 열로 옮기는지 확인한다. */
class ListingDetailsMigrationTests {
    @Test
    void existingRoomTypesAndRentsMoveToTheNewColumns() {
        String url = "jdbc:h2:mem:listing_v8_" + UUID.randomUUID().toString().replace("-", "")
                + ";MODE=MySQL;DB_CLOSE_DELAY=-1";
        // H2는 CHECK 제약을 만든 세션이 닫히면 이후 검사에서 오류를 내므로 한 연결을 계속 쓴다.
        var dataSource = new SingleConnectionDataSource(url, "sa", "", true);
        Flyway.configure().dataSource(dataSource).target("7").load().migrate();
        JdbcTemplate jdbc = new JdbcTemplate(dataSource);
        String owner = UUID.randomUUID().toString();
        jdbc.update("INSERT INTO members (id, identity_provider, provider_subject, role) VALUES (?, 'google', ?, ?)",
                owner, owner.getBytes(), "USER");
        String oneRoom = insert(jdbc, owner, "ONE_ROOM", 600_000L);
        String twoRoom = insert(jdbc, owner, "TWO_ROOM", 0L);
        String officetel = insert(jdbc, owner, "OFFICETEL", null);
        String other = insert(jdbc, owner, "OTHER", 1L);
        // 보증금·월세 0원으로 공개됐던 매물은 새 공개 조건을 만족하지 못해 비공개로 내려간다.
        String zeroPublished = insert(jdbc, owner, "ONE_ROOM", 0L);
        jdbc.update("UPDATE listings SET status = 'PUBLISHED', deposit_won = 0 WHERE id = ?", zeroPublished);
        String validPublished = insert(jdbc, owner, "ONE_ROOM", 500_000L);
        jdbc.update("UPDATE listings SET status = 'PUBLISHED', deposit_won = 10000000 WHERE id = ?", validPublished);

        Flyway.configure().dataSource(dataSource).load().migrate();

        assertThat(row(jdbc, oneRoom)).containsEntry("ROOM_COUNT", 1).containsEntry("TRANSACTION_TYPE", "MONTHLY")
                .containsEntry("ROOM_STRUCTURE", null).containsEntry("PROPERTY_TYPE", null);
        assertThat(row(jdbc, twoRoom)).containsEntry("ROOM_COUNT", 2).containsEntry("ROOM_STRUCTURE", "TWO_ROOM")
                .containsEntry("TRANSACTION_TYPE", "JEONSE").containsEntry("MONTHLY_RENT_WON", null);
        assertThat(row(jdbc, officetel)).containsEntry("PROPERTY_TYPE", "OFFICETEL")
                .containsEntry("TRANSACTION_TYPE", null).containsEntry("ROOM_COUNT", null);
        assertThat(row(jdbc, other)).containsEntry("PROPERTY_TYPE", null).containsEntry("ROOM_STRUCTURE", null)
                .containsEntry("ROOM_COUNT", null).containsEntry("TRANSACTION_TYPE", "MONTHLY");
        assertThat(jdbc.queryForObject("SELECT status FROM listings WHERE id = ?", String.class, zeroPublished))
                .isEqualTo("DRAFT");
        assertThat(jdbc.queryForObject("SELECT status FROM listings WHERE id = ?", String.class, validPublished))
                .isEqualTo("PUBLISHED");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS"
                + " WHERE UPPER(TABLE_NAME) = 'LISTINGS' AND UPPER(COLUMN_NAME) = 'ROOM_TYPE'", Integer.class)).isZero();
    }

    private static String insert(JdbcTemplate jdbc, String owner, String roomType, Long rent) {
        String id = UUID.randomUUID().toString();
        jdbc.update("""
                INSERT INTO listings (id, owner_id, status, title, monthly_rent_won, room_type, created_at, updated_at)
                VALUES (?, ?, 'DRAFT', '매물', ?, ?, 0, 0)
                """, id, owner, rent, roomType);
        return id;
    }

    private static Map<String, Object> row(JdbcTemplate jdbc, String id) {
        return jdbc.queryForMap("SELECT property_type, room_structure, room_count, transaction_type, monthly_rent_won FROM listings"
                + " WHERE id = ?", id);
    }
}
