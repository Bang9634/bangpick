-- 매물 상세 항목(결정 0011). 모든 새 열은 NULL 허용이며 NULL은 "미확인"이다. 0과 FALSE는 실제 값이다.
-- 코드 값은 백엔드가 검증하고, 옵션·관리비 포함 항목은 코드 추가 때 DB 제약을 바꾸지 않도록 매핑 표에 둔다.
ALTER TABLE listings ADD COLUMN address_detail VARCHAR(100) NULL;
ALTER TABLE listings ADD COLUMN building_name VARCHAR(100) NULL;
ALTER TABLE listings ADD COLUMN property_type VARCHAR(20) NULL;
ALTER TABLE listings ADD COLUMN transaction_type VARCHAR(20) NULL;
ALTER TABLE listings ADD COLUMN room_structure VARCHAR(30) NULL;
ALTER TABLE listings ADD COLUMN sale_price_won BIGINT NULL;
ALTER TABLE listings ADD COLUMN maintenance_fee_won BIGINT NULL;
ALTER TABLE listings ADD COLUMN supply_area_m2 DECIMAL(7, 2) NULL;
ALTER TABLE listings ADD COLUMN floor_number INT NULL;
ALTER TABLE listings ADD COLUMN total_floors INT NULL;
ALTER TABLE listings ADD COLUMN room_count INT NULL;
ALTER TABLE listings ADD COLUMN bathroom_count INT NULL;
ALTER TABLE listings ADD COLUMN direction VARCHAR(2) NULL;
ALTER TABLE listings ADD COLUMN direction_basis VARCHAR(20) NULL;
ALTER TABLE listings ADD COLUMN approval_date DATE NULL;
ALTER TABLE listings ADD COLUMN parking_available BOOLEAN NULL;
ALTER TABLE listings ADD COLUMN heating_type VARCHAR(20) NULL;
ALTER TABLE listings ADD COLUMN move_in_type VARCHAR(20) NULL;
ALTER TABLE listings ADD COLUMN move_in_date DATE NULL;
ALTER TABLE listings ADD COLUMN min_contract_months INT NULL;
ALTER TABLE listings ADD COLUMN pets_allowed BOOLEAN NULL;
ALTER TABLE listings ADD COLUMN move_in_registration BOOLEAN NULL;
ALTER TABLE listings ADD COLUMN jeonse_loan_available BOOLEAN NULL;

-- 기존 방 형태를 새 열로 옮긴다. OTHER는 옮길 값이 없다.
UPDATE listings SET room_count = 1 WHERE room_type = 'ONE_ROOM';
UPDATE listings SET room_structure = 'TWO_ROOM', room_count = 2 WHERE room_type = 'TWO_ROOM';
UPDATE listings SET property_type = 'OFFICETEL' WHERE room_type = 'OFFICETEL';
-- 이전에는 월세 0을 전세로 읽었다.
-- 전세에는 월세가 없으므로 0을 NULL로 바꾼다(0은 실제 값이라는 규칙과 맞춘다).
UPDATE listings SET transaction_type = 'JEONSE', monthly_rent_won = NULL WHERE monthly_rent_won = 0;
UPDATE listings SET transaction_type = 'MONTHLY' WHERE monthly_rent_won > 0;

-- 새 공개 조건(전세는 0보다 큰 보증금, 월세는 0보다 큰 월세)을 만족하지 못하는 공개 매물은 비공개로 내린다.
-- 예: 보증금 0원·월세 0원으로 공개됐던 매물. 공개 버전 지정도 함께 지운다(불변 조건).
UPDATE listings SET status = 'DRAFT', published_tour_id = NULL
WHERE status = 'PUBLISHED' AND (
    transaction_type IS NULL
    OR (transaction_type = 'JEONSE' AND (deposit_won IS NULL OR deposit_won <= 0))
    OR (transaction_type = 'MONTHLY' AND (deposit_won IS NULL OR monthly_rent_won IS NULL OR monthly_rent_won <= 0)));

ALTER TABLE listings DROP CONSTRAINT ck_listings_room_type;
ALTER TABLE listings DROP COLUMN room_type;

-- kind는 OPTION(시설·옵션) 또는 FEE_INCLUDED(관리비 포함 항목)이다.
CREATE TABLE listing_features (
    listing_id CHAR(36) NOT NULL,
    kind VARCHAR(20) NOT NULL,
    code VARCHAR(40) NOT NULL,
    PRIMARY KEY (listing_id, kind, code),
    CONSTRAINT fk_listing_features_listing FOREIGN KEY (listing_id) REFERENCES listings (id),
    CONSTRAINT ck_listing_features_kind CHECK (kind IN ('OPTION', 'FEE_INCLUDED'))
);
