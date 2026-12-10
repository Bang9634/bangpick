import { setupWorker } from 'msw/browser'
import { applyMockLoginFromUrl } from './session'
import { authHandlers } from './handlers/auth'
import { mediaHandlers } from './handlers/media'

export async function startMocking() {
  applyMockLoginFromUrl()
  const worker = setupWorker(...authHandlers, ...mediaHandlers)
  await worker.start({
    // Vite 모듈·정적 파일은 그대로 통과시키고, handler가 없는 /api 요청만 알린다.
    onUnhandledFrame({ frame, defaults }) {
      const { request } = frame.data as { request?: Request }
      if (request && new URL(request.url).pathname.startsWith('/api/')) defaults.warn()
    },
  })
}
