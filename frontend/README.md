# 프론트엔드

React + TypeScript + Vite 프론트엔드 프로젝트입니다. 현재 구현 범위는 [개발 안내](../docs/development.md#현재-구현-상태)를 참고합니다.

```sh
npm ci
npm run dev
npm run lint
npm run build
```

이 디렉토리에서 실행합니다. 권장 Node.js는 루트 `.node-version`을 따릅니다. 개발 주소는 `http://localhost:8088`이며 `/api` 요청은 로컬 백엔드 8080 포트로 프록시합니다. Compose 프론트도 기본 포트로 8088을 사용하므로, Vite로 전환할 때는 저장소 루트에서 `docker compose stop frontend`를 먼저 실행합니다. 브라우저에 노출되는 `VITE_` 변수에는 비밀정보를 넣지 않습니다.

## 구조

| 위치 | 역할 |
| --- | --- |
| `src/app/` | 라우터(React Router), Provider, 공통 레이아웃 |
| `src/lib/api/client.ts` | `/api` 공통 요청(CSRF 헤더, `no-store`, 상태 코드별 `ApiError`) |
| `src/auth/`, `src/media/` | 기능별 API 함수와 훅. 화면은 이 모듈을 호출만 합니다 |
| `src/pages/` | 라우트에 연결하는 화면. 소개 화면 그림은 `src/pages/home/` |
| `src/components/ui/` | shadcn/ui 컴포넌트. `npx shadcn add <이름>`으로 추가합니다 |
| `src/mocks/` | MSW handler(개발 서버 전용) |
| `src/dev/` | `/_dev` 개발 테스트 페이지(운영 빌드 제외) |

서버 상태는 TanStack Query로 관리합니다. 스타일은 Tailwind CSS v4와 shadcn/ui(`base-nova`, Base UI 기반)이며, 루트 [`DESIGN.md`](../DESIGN.md)를 옮긴 `src/index.css`의 CSS 변수가 디자인 토큰입니다. 경로 별칭 `@/`는 `src/`를 가리킵니다.

## 화면 구조

| 경로 | 화면 | 접근 | 상태 |
| --- | --- | --- | --- |
| `/` | 소개 | 누구나 | 구현 |
| `/map` | 지도와 매물 정보 | 누구나 | 구현 |
| `/listings/:listingId` | 매물 상세(공유 링크) | 누구나 | 구현 |
| `/my/listings` | 내 매물 | 로그인 | 구현 |
| `/my/listings/new` | 매물 등록 | 로그인 | 구현 |
| `/my/listings/:listingId` | 매물 관리(정보·영상·검수·공개) | 로그인 | 구현 |
| `/admin/listings` | 매물 숨김 관리 | 관리자 | 자리만 있음(관리자용 매물 목록 API 없음) |

로그인·관리자 확인(`src/auth/RequireMember.tsx`)은 화면 표시용이며 실제 권한은 백엔드가 검사합니다. 3D 투어는 별도 경로 없이 상세 화면의 전체 화면 오버레이로 엽니다. mock 모드에서는 `/?mockLogin=USER` 또는 `/?mockLogin=ADMIN`으로 로그인 상태를 바꿔 확인합니다.

등록자 화면은 매물 정보 입력 → 사진 → 방 영상 올리기 → 3D 결과 확인·승인 → 지도에 공개 순서로 진행합니다. 상세 항목은 빈 칸이 미확인이고, 예·아니요 항목은 미확인·가능·불가를 고릅니다. 사진은 최대 10장이며 브라우저가 긴 변 1600px 이하로 줄여 다시 인코딩한 뒤(촬영 위치 등 EXIF 제거) OCI에 직접 올립니다. 비공개 매물은 화면 아래에서 지울 수 있습니다. 금액은 만원 단위로 입력받아 원 단위로 저장하고, 카카오맵 키가 있으면 주소 검색과 지도 클릭으로 위치를 고릅니다(없으면 위도·경도 직접 입력). mock은 영상 저장 확인 뒤 약 8초가 지나면 3D 결과를 만든 것으로 처리하고, 공개한 매물은 방문자 지도에도 나타납니다. mock 데이터는 메모리에만 있어 새로고침하면 사라집니다.

## 3D 투어 뷰어

`src/viewer/`의 `TourViewer`는 PLY(3DGS, Spark)와 충돌 데이터 GLB(`room.collision.glb`, 있으면)를 같은 좌표계로 겹쳐 띄웁니다. 방문자 투어, 등록자 결과 보기, `/_dev/media` 미리보기가 같은 뷰어를 씁니다.

| 기기 | 이동 | 시점 |
| --- | --- | --- |
| 데스크톱 | W A S D·방향키(보는 방향 기준 수평 이동, Shift는 2배) | 마우스 끌기(오르빗), 휠 확대 |
| 터치 기기 | 왼쪽 아래 가상 조이패드 | 한 손가락 끌기(오르빗), 두 손가락 확대 |

- 충돌 데이터가 있으면 이동과 오르빗 모두 벽 앞에서 멈추고 벽을 따라 미끄러집니다. 카메라는 장면 크기에 비례한 반지름의 구로 봅니다. 광선 검사는 `three-mesh-bvh`의 BVH로 빠르게 합니다.
- 충돌 데이터가 없거나 불러오지 못하면 벽을 통과해 자유롭게 움직이며 화면에 그렇게 알립니다. "이동 제한 영역" 버튼으로 충돌 메시를 선으로 겹쳐 볼 수 있습니다.
- 시작 카메라와 위쪽 방향은 아직 투어 데이터에 없어 모델 전체가 보이는 위치(y축 위)에서 시작하고, "시점 초기화"로 돌아갑니다. 높이는 이동으로 바뀌지 않습니다.
- mock은 정육면체 PLY와 같은 크기의 상자 GLB를 충돌 데이터로 줍니다.

## 방문자 지도

`/map`은 카카오맵에 공개 매물을 표시하고, 마커를 누르면 매물 정보를, "3D로 방 둘러보기"를 누르면 전체 화면 3D 투어를 엽니다. 같은 근사 위치에 겹친 매물은 클러스터를 눌러 목록으로 고릅니다. 지도 SDK 선택 이유는 [결정 0010](../docs/decisions/0010-kakao-map-and-listing-photos.md)에 있습니다.

카카오맵 JavaScript 키는 환경변수 `VITE_KAKAO_MAP_APP_KEY`로 받습니다.

1. [Kakao Developers](https://developers.kakao.com)에서 앱을 만들고 카카오맵 API를 활성화합니다.
2. 앱의 Web 플랫폼에 화면을 여는 주소를 등록합니다. 로컬은 `http://localhost:8088`과 `http://127.0.0.1:8088`입니다. 배포 주소도 추가합니다.
3. Vite 개발 서버는 `frontend/.env.local`(Git 제외)에 `VITE_KAKAO_MAP_APP_KEY=<JavaScript 키>`를 적습니다. 이 디렉토리에서 `cp .env.example .env.local`(PowerShell은 `Copy-Item .env.example .env.local`)로 만든 뒤 값을 채웁니다. Compose는 루트 `.env`의 같은 변수를 빌드 인자로 넘기므로, 바꾸면 `docker compose up --build`로 다시 빌드합니다.

이 키는 번들에 그대로 들어가 브라우저에 보이는 공개 값입니다. 다른 사이트에서 쓰지 못하게 막는 것은 콘솔의 도메인 등록입니다. 그래도 팀 공용 키를 저장소에 커밋하지는 않습니다.

`localhost`처럼 누구나 띄울 수 있는 주소를 등록한 키는, 키를 아는 사람이 자기 컴퓨터에서 그대로 쓸 수 있습니다. 이 키로 할 수 있는 일은 지도 표시뿐이라 피해는 쿼터 소모에 그치지만, 배포할 때는 앱을 나눕니다.

| 앱 | 등록 도메인 | 키 보관 |
| --- | --- | --- |
| 개발용 | `localhost:8088`, `127.0.0.1:8088` | 각자 `frontend/.env.local`, 루트 `.env`(Git 제외) |
| 운영용 | 실제 배포 도메인만 | 배포 환경의 빌드 인자 |

유료 사용을 켜지 않으면 쿼터를 넘어도 지도가 표시되지 않을 뿐 요금은 청구되지 않습니다. 사용량이 이상하게 늘면 콘솔에서 키를 재발급하고 환경변수 값을 바꿉니다. 키가 없거나 잘못되면 지도 대신 안내 문구가 표시되고, 키가 없을 때는 대한민국 전체 범위의 매물 목록으로 상세·투어 흐름을 확인할 수 있습니다.

## API mock (MSW)

백엔드 없이 화면을 개발할 때 [계약](../contracts/README.md)대로 응답을 흉내 냅니다.

```sh
VITE_API_MOCK=1 npm run dev
```

Windows PowerShell에서는 `$env:VITE_API_MOCK=1; npm run dev`를 씁니다. 값이 없으면 로컬 백엔드로 프록시합니다. Mock은 개발 서버에서만 켜지며 운영 빌드에는 MSW 코드와 워커 스크립트가 포함되지 않습니다.

- **로그인.** 로그인 링크는 `/?mockLogin=USER`로 이동해 가짜 회원 세션을 만듭니다. 관리자는 주소에 `?mockLogin=ADMIN`을 붙여 엽니다. 상태는 탭의 `sessionStorage`에 남고 로그아웃하면 지워집니다.
- **영상 전송.** 저장 확인 후 3초 동안 `QUEUED`, 8초까지 `PROCESSING`, 그 뒤 `RESULT_READY`가 됩니다. 스토리지 URL은 가짜 주소이고, 미리보기는 코드에서 만든 정육면체 PLY를 돌려줍니다. 작업 목록은 메모리에만 있어 새로고침하면 사라집니다.
- **방문자 매물.** 서울·부산의 공개 매물 6개를 돌려줍니다. 그중 두 개는 같은 근사 위치라 지도에서 하나의 클러스터로 겹칩니다. 둘러보기는 정육면체 PLY를 엽니다.
- **새 API.** 계약을 먼저 `contracts/README.md`에 적고 `src/mocks/handlers/`에 handler를 추가한 뒤 `src/mocks/browser.ts`에 등록합니다.

## 개발용 인증 테스트

Vite 개발 서버에서 `http://localhost:8088/_dev`의 **인증 테스트**를 선택하거나 `http://localhost:8088/_dev/auth`로 바로 접속합니다. 실제 Google 로그인을 검증하려면 [백엔드 로그인 설정](../backend/README.md#google-로그인-개발-환경)을 적용하고 `BANGPICK_WEB_ORIGIN`에 설정한 주소로 화면을 엽니다. 같은 주소와 탭에서 로그인을 시작하면 인증 테스트 화면으로 돌아옵니다.

1. 비로그인 상태에서 **접근 확인**을 눌러 `GET /api/admin/access`가 `401`을 반환하는지 확인합니다.
2. **Google로 로그인** 후 회원 ID, 표시 이름, 역할을 확인합니다. **접근 확인**을 실행하면 일반 회원은 `403`, 관리자는 `204`를 받습니다. 테스트 계정의 역할이 바뀌면 **회원 정보 다시 조회**를 누릅니다. [첫 관리자 지정 절차](../backend/README.md#첫-관리자-지정)
3. **로그아웃** 후 회원 정보가 사라지고, **접근 확인**에서 다시 `401`이 표시되는지 확인합니다.

영상 전송과 PLY 미리보기는 `http://localhost:8088/_dev/media`에서 확인합니다. `npm run build` 결과에는 개발 페이지 모듈이 포함되지 않습니다. `npm run preview`에서 `/_dev`와 `/_dev/auth`를 직접 열어 '페이지를 찾을 수 없습니다' 화면이 표시되는지 확인할 수 있습니다.

## 영상 전송과 PLY 미리보기

기본 화면에는 프로젝트 소개와 [Google 로그인 설정](../backend/README.md#google-로그인-개발-환경)에 따른 로그인·로그아웃 조작이 표시됩니다. 영상 전송 API와 뷰어는 매물 화면에서 호출할 수 있도록 `src/media/`에 두었습니다. 실제 전송에는 [백엔드의 OCI 전송 기능](../backend/README.md#oci-파일-전송-개발-환경)이 켜져 있어야 합니다. 전송 함수의 인증 인자에 `null`을 전달하면 로그인 세션을 사용하며, 로컬 개발 토큰을 사용할 때는 토큰 문자열을 전달합니다.

- `uploadSourceVideo`는 임시 URL로 영상을 올리고 작업 ID를 반환합니다. `confirmVideoUpload`로 저장 확인을 요청하며, 이 단계가 실패하면 파일을 다시 올리지 않고 확인만 재시도할 수 있습니다.
- `getMediaJob`으로 작업 상태를 조회합니다. 화면에서는 대기·처리 중일 때 5초마다 다시 조회하는 `useMediaJob` 훅을 씁니다. 결과가 준비되면 `requestResultPreview`가 반환한 전송 정보를 `ResultViewer`에 전달해 PLY를 내려받고 표시합니다.

파일 본문은 브라우저와 OCI가 직접 주고받고, 백엔드 접근 토큰은 OCI에 보내지 않습니다. 실제 API 형식은 [영상·PLY 전송 계약](../contracts/README.md#영상ply-전송)을 참고하세요.
