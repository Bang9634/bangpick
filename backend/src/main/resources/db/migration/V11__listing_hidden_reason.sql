-- 관리자 숨김 사유와 처리 기록. 숨긴 동안만 값이 있고 해제하면 지운다.
-- 이 버전 이전에 숨긴 매물은 사유·관리자·시각을 알 수 없으므로 NULL로 둔다.
ALTER TABLE listings ADD COLUMN hidden_reason VARCHAR(500) NULL;
ALTER TABLE listings ADD COLUMN hidden_by CHAR(36) NULL;
ALTER TABLE listings ADD COLUMN hidden_at BIGINT NULL;
ALTER TABLE listings ADD CONSTRAINT fk_listings_hidden_by FOREIGN KEY (hidden_by) REFERENCES members (id);
-- 기록은 세 값이 모두 비었거나(이전에 숨긴 매물·숨기지 않은 매물), 숨긴 매물에 세 값이 모두 있어야 한다.
ALTER TABLE listings ADD CONSTRAINT ck_listings_hidden_record
    CHECK ((hidden_reason IS NULL AND hidden_by IS NULL AND hidden_at IS NULL)
        OR (status = 'HIDDEN' AND hidden_reason IS NOT NULL AND hidden_by IS NOT NULL AND hidden_at IS NOT NULL));
-- 관리자 목록은 상태별로 최근 수정 순(updated_at DESC, id DESC)으로 읽는다.
CREATE INDEX idx_listings_status_updated ON listings (status, updated_at);
