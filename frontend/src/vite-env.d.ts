/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** 개발 서버에서 '1'이면 MSW로 /api 응답을 흉내 낸다. */
  readonly VITE_API_MOCK?: string
  /** 카카오맵 JavaScript 키. 브라우저에 노출되며 카카오 콘솔에 등록한 도메인에서만 동작한다. */
  readonly VITE_KAKAO_MAP_APP_KEY?: string
}
