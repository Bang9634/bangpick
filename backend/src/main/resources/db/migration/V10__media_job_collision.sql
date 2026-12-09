-- 투어 충돌 파일(결정 0011). 결과 PLY와 같은 접두사의 room.collision.glb이며 선택 사항이다.
-- 기존 작업은 충돌 파일이 없으므로 NULL로 둔다.
ALTER TABLE media_jobs ADD COLUMN collision_par_id VARCHAR(4096) NULL;
ALTER TABLE media_jobs ADD COLUMN collision_key VARCHAR(200) NULL;
ALTER TABLE media_jobs ADD COLUMN collision_bytes BIGINT NULL;
