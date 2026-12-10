import { setupWorker } from 'msw/browser'
import { applyMockLoginFromUrl } from './session'
import { authHandlers } from './handlers/auth'
import { listingHandlers } from './handlers/listings'
import { mediaHandlers } from './handlers/media'
import { adminListingHandlers, ownerListingHandlers } from './handlers/ownerListings'

export async function startMocking() {
  applyMockLoginFromUrl()
  const worker = setupWorker(...authHandlers, ...mediaHandlers, ...ownerListingHandlers, ...adminListingHandlers,
    ...listingHandlers)
  await worker.start({
    // Vite 모듈·정적 파일은 그대로 통과시키고, handler가 없는 /api 요청만 알린다.
    onUnhandledFrame({ frame, defaults }) {
      const { request } = frame.data as { request?: Request }
      if (!request) return
      // 카카오 지도 타일(mts.kakaocdn.net/api/...)처럼 경로만 /api로 시작하는 외부 요청은 경고하지 않는다.
      const url = new URL(request.url)
      if (url.origin === location.origin && url.pathname.startsWith('/api/')) defaults.warn()
    },
  })
}
