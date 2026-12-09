-- 매물 사진과 매물 삭제 표시(결정 0011).
-- sort_order는 READY 사진의 순서(0이 대표 사진)이고 UPLOADING이면 NULL이다.
-- upload_grant_id는 회수하기 전까지의 쓰기 권한 ID이며 응답·로그에 넣지 않는다.
CREATE TABLE listing_photos (
    id CHAR(36) PRIMARY KEY,
    listing_id CHAR(36) NOT NULL,
    object_key VARCHAR(200) NOT NULL,
    content_type VARCHAR(40) NOT NULL,
    size_bytes BIGINT NOT NULL,
    status VARCHAR(20) NOT NULL,
    sort_order INT NULL,
    upload_grant_id VARCHAR(4096) NULL,
    created_at BIGINT NOT NULL,
    CONSTRAINT uq_listing_photos_key UNIQUE (object_key),
    CONSTRAINT fk_listing_photos_listing FOREIGN KEY (listing_id) REFERENCES listings (id),
    CONSTRAINT ck_listing_photos_status CHECK (status IN ('UPLOADING', 'READY'))
);
CREATE INDEX idx_listing_photos_listing ON listing_photos (listing_id, sort_order);

-- 등록자가 지운 매물은 DELETED로 표시하고 모든 매물 API에서 없는 것으로 다룬다.
ALTER TABLE listings DROP CONSTRAINT ck_listings_status;
ALTER TABLE listings ADD CONSTRAINT ck_listings_status
    CHECK (status IN ('DRAFT', 'PUBLISHED', 'HIDDEN', 'DELETED'));
