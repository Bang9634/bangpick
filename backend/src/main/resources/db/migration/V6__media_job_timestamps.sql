-- 작업 생성·변경 시각(Unix 초). 이 버전 이전에 만든 행은 실제 시각을 알 수 없으므로
-- V4의 queued_at과 같이 0을 시각 미상 표시값으로 둔다. 새 행은 저장소가 값을 직접 기록한다.
-- updated_at은 상태·결과 변경 시각이며, heartbeat에 의한 점유 연장은 포함하지 않는다.
ALTER TABLE media_jobs ADD COLUMN created_at BIGINT NOT NULL DEFAULT 0;
ALTER TABLE media_jobs ADD COLUMN updated_at BIGINT NOT NULL DEFAULT 0;
