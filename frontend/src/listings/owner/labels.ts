import type { JobErrorCode } from '@/media/api'

/** 계약의 오류 코드는 표시 문구가 아니므로 안내 문구와 다음 행동은 여기서 정한다. */
export const jobErrorMessages: Record<JobErrorCode, string> = {
  INPUT_DOWNLOAD_FAILED: '처리 서버가 영상을 받지 못했습니다. 계속 실패하면 영상을 다시 올려 주세요.',
  PROCESSING_FAILED: '3D로 만드는 중 오류가 났습니다. 영상을 다시 올려 주세요.',
  INSUFFICIENT_REGISTERED_IMAGES: '영상에서 방의 구조를 충분히 찾지 못했습니다. 방 전체를 천천히, 장면이 서로 겹치게 다시 찍어 올려 주세요.',
  LEASE_EXPIRED: '처리 시간이 너무 오래 걸려 중단됐습니다. 운영자가 확인한 뒤 다시 처리합니다.',
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' })
}
