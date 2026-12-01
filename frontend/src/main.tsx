import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app/App'
import './index.css'

async function prepare() {
  if (!import.meta.env.DEV) return
  // 라우터가 현재 주소를 읽기 전에 개발 페이지의 로그인 복귀 주소를 복원한다.
  const { restoreDevAuthReturn } = await import('./dev/navigation')
  restoreDevAuthReturn()
  if (import.meta.env.VITE_API_MOCK === '1') {
    const { startMocking } = await import('./mocks/browser')
    await startMocking()
  }
}

void prepare().then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
})
