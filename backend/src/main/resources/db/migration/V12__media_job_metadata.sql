-- 기존 작업은 메타데이터가 없으므로 NULL로 유지함.
ALTER TABLE media_jobs ADD COLUMN metadata_par_id VARCHAR(4096) NULL;
ALTER TABLE media_jobs ADD COLUMN metadata_key VARCHAR(200) NULL;
ALTER TABLE media_jobs ADD COLUMN metadata_bytes BIGINT NULL;
