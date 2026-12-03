/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** 개발 서버에서 '1'이면 MSW로 /api 응답을 흉내 낸다. */
  readonly VITE_API_MOCK?: string
}
