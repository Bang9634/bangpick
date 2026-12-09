-- 매물과 투어 버전(결정 0009). ID 형식은 참조 대상 컬럼과 맞춘다:
-- members.id는 CHAR(36), media_jobs.id는 VARCHAR(36)이다.
-- media_jobs.owner_id에는 회원이 아닌 개발 소유자 값이 있으므로 외래 키를 걸지 않는다.
CREATE TABLE listings (
    id CHAR(36) PRIMARY KEY,
    owner_id CHAR(36) NOT NULL,
    status VARCHAR(20) NOT NULL,
    title VARCHAR(100) NOT NULL,
    description VARCHAR(2000) NULL,
    address VARCHAR(200) NULL,
    region_name VARCHAR(100) NULL,
    latitude DECIMAL(9, 6) NULL,
    longitude DECIMAL(9, 6) NULL,
    approx_latitude DECIMAL(6, 3) NULL,
    approx_longitude DECIMAL(6, 3) NULL,
    deposit_won BIGINT NULL,
    monthly_rent_won BIGINT NULL,
    area_m2 DECIMAL(7, 2) NULL,
    room_type VARCHAR(20) NULL,
    published_tour_id CHAR(36) NULL,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    CONSTRAINT fk_listings_owner FOREIGN KEY (owner_id) REFERENCES members (id),
    CONSTRAINT ck_listings_status CHECK (status IN ('DRAFT', 'PUBLISHED', 'HIDDEN')),
    CONSTRAINT ck_listings_room_type CHECK (room_type IS NULL OR room_type IN ('ONE_ROOM', 'TWO_ROOM', 'OFFICETEL', 'OTHER'))
);
CREATE INDEX idx_listings_owner ON listings (owner_id, created_at);
-- 방문자 지도 조회는 근사 좌표만 사용한다.
CREATE INDEX idx_listings_public_area ON listings (status, approx_latitude, approx_longitude);

CREATE TABLE listing_tours (
    id CHAR(36) PRIMARY KEY,
    listing_id CHAR(36) NOT NULL,
    job_id VARCHAR(36) NOT NULL,
    review_status VARCHAR(20) NOT NULL,
    reviewed_by CHAR(36) NULL,
    reviewed_at BIGINT NULL,
    approved_at BIGINT NULL,
    created_at BIGINT NOT NULL,
    CONSTRAINT uq_listing_tours_job UNIQUE (job_id),
    -- 매물이 다른 매물의 투어를 공개 버전으로 가리키지 못하게 하는 복합 외래 키의 대상이다.
    CONSTRAINT uq_listing_tours_listing UNIQUE (id, listing_id),
    CONSTRAINT fk_listing_tours_listing FOREIGN KEY (listing_id) REFERENCES listings (id),
    CONSTRAINT fk_listing_tours_job FOREIGN KEY (job_id) REFERENCES media_jobs (id),
    CONSTRAINT fk_listing_tours_reviewer FOREIGN KEY (reviewed_by) REFERENCES members (id),
    CONSTRAINT ck_listing_tours_review CHECK (review_status IN ('PENDING', 'APPROVED', 'REJECTED'))
);

CREATE INDEX idx_listing_tours_listing ON listing_tours (listing_id, created_at);

ALTER TABLE listings ADD CONSTRAINT fk_listings_published_tour
    FOREIGN KEY (published_tour_id, id) REFERENCES listing_tours (id, listing_id);

-- 기존 작업은 매물과 연결되지 않으므로 NULL로 둔다.
ALTER TABLE media_jobs ADD COLUMN listing_id CHAR(36) NULL;
ALTER TABLE media_jobs ADD CONSTRAINT fk_media_jobs_listing FOREIGN KEY (listing_id) REFERENCES listings (id);
CREATE INDEX idx_media_jobs_listing ON media_jobs (listing_id, created_at);
