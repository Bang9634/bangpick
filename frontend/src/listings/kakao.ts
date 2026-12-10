import { useKakaoLoader } from 'react-kakao-maps-sdk'

/** 브라우저에 노출되는 공개 키. 카카오 콘솔에 등록한 도메인에서만 동작한다. 없으면 지도 기능을 끈다. */
export const kakaoAppKey = import.meta.env.VITE_KAKAO_MAP_APP_KEY?.trim() ?? ''

/**
 * 카카오맵 SDK를 불러온다. SDK 로더는 앱 전체에서 한 번만 같은 옵션으로 불러야 하므로(다르면 오류),
 * 방문자 지도(클러스터)와 등록자 위치 선택(주소 검색)이 필요한 라이브러리를 여기서 함께 지정한다.
 */
export function useKakaoMapSdk(appKey: string) {
  return useKakaoLoader({
    appkey: appKey, libraries: ['clusterer', 'services'], url: 'https://dapi.kakao.com/v2/maps/sdk.js',
  })
}
