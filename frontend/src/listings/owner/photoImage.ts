import { MAX_PHOTO_BYTES } from './api'

/** 고르기 전 원본 파일의 상한. 줄인 뒤의 상한(5 MiB)은 따로 확인한다. */
export const MAX_SOURCE_PHOTO_BYTES = 30 * 1024 * 1024
const MAX_SIDE = 1600

export type PreparedPhoto = { blob: Blob; contentType: 'image/webp' | 'image/jpeg' }

function encode(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise(resolve => canvas.toBlob(resolve, type, quality))
}

/**
 * 사진을 긴 변 1600px 이하로 줄여 다시 인코딩한다. 캔버스에 다시 그리므로 EXIF(촬영 위치 포함)가 지워진다
 * (결정 0011). 크기와 관계없이 항상 다시 인코딩한다. WebP를 만들 수 없는 브라우저는 JPEG로 만든다.
 */
export async function preparePhoto(file: File): Promise<PreparedPhoto> {
  if (!file.type.startsWith('image/')) throw new Error('사진 파일만 올릴 수 있습니다.')
  if (file.size > MAX_SOURCE_PHOTO_BYTES) throw new Error('30MB보다 큰 사진은 올릴 수 없습니다.')
  let bitmap: ImageBitmap
  try {
    // 휴대폰 사진의 회전 정보는 그림에 반영한 뒤 버린다.
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    throw new Error('사진을 읽지 못했습니다. JPEG·PNG·WebP 사진인지 확인하세요.')
  }
  const canvas = document.createElement('canvas')
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new Error('이 브라우저에서는 사진을 줄일 수 없습니다.')
    // JPEG로 만들 때 투명한 부분이 검게 되지 않도록 흰 바탕을 깐다.
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  } finally {
    bitmap.close()
  }

  for (const quality of [0.85, 0.7, 0.55]) {
    const webp = await encode(canvas, 'image/webp', quality)
    // WebP를 지원하지 않으면 다른 형식(PNG)이 나오므로 JPEG로 다시 만든다.
    const blob = webp?.type === 'image/webp' ? webp : await encode(canvas, 'image/jpeg', quality)
    if (blob && (blob.type === 'image/webp' || blob.type === 'image/jpeg') && blob.size <= MAX_PHOTO_BYTES) {
      return { blob, contentType: blob.type }
    }
  }
  throw new Error('사진을 5MB 이하로 줄이지 못했습니다.')
}
