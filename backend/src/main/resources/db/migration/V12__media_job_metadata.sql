-- 기존 작업은 메타데이터가 없으므로 NULL로 유지함.
-- MySQL의 행 크기 제한을 피하기 위해 긴 PAR 식별자는 TEXT에 저장한다.
ALTER TABLE media_jobs ADD COLUMN metadata_par_id TEXT NULL;
ALTER TABLE media_jobs ADD COLUMN metadata_key VARCHAR(200) NULL;
ALTER TABLE media_jobs ADD COLUMN metadata_bytes BIGINT NULL;
