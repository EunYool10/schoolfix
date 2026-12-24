# 설치와 운영

[README](../README.md)로 돌아가기 · [기능 자세히 보기](features.md) · [API](api.md)

## 로컬에서 실행하기

**필요한 것:** Node.js 22.12 이상

```bash
npm install
npm run dev          # http://localhost:3000
```

`.env.local` 파일을 만들어 값을 채웁니다. ([`.env.example`](../.env.example) 참고)

```bash
OPENAI_API_KEY="sk-..."
STAFF_PASSWORD_HASH="$2b$12$..."
```

키가 없어도 **신고 등록·조회·검색·필터·PDF·인쇄는 그대로 동작합니다.** 키가 없을 때 달라지는 점은 다음과 같습니다.

- 위험도 분석과 AI 요약은 꺼집니다.
- AI 추가 질문 없이 바로 접수합니다.
- 부적절한 내용 검사는 욕설 필터만 적용합니다. 사진이 붙은 신고는 안전성 검사를 할 수 없으므로 공개 전에 운영진 검토로 보류됩니다.

### 환경 변수

| 변수 | 필수 | 설명 |
|---|---|---|
| `OPENAI_API_KEY` | AI 기능 사용 시 | 위험도 분석, AI 요약, AI 추가 질문, 신고 글·사진 안전성 검사(Moderation) |
| `STAFF_PASSWORD_HASH` | 처음 설정 시 | 공용 운영진 계정(아이디 `admin`, 관리자 권한)의 bcrypt 해시 |
| `SCHOOL_TEACHER_PASSWORD_HASHES` | 교사 로그인 사용 시 | 학교 ID별 비밀번호 bcrypt 해시를 담은 JSON 객체 |
| `SUPABASE_URL` | 영구 저장 시 | Supabase Project URL. 아래 키와 함께 설정 |
| `SUPABASE_SECRET_KEY` | 영구 저장 시 | 서버 전용 Secret key(`sb_secret_...`) |
| `SUPABASE_SERVICE_ROLE_KEY` | 선택 | 구형 `service_role` JWT. `SUPABASE_SECRET_KEY` 대신 씀 |
| `SUPABASE_PHOTO_BUCKET` | 선택 | 신고 사진용 비공개 Storage 버킷 이름. 기본 `report-photos` |
| `SUPABASE_BACKUP_BUCKET` | 선택 | 자동 백업용 비공개 Storage 버킷 이름. 기본 `schoolfix-backups` (서버가 만듦) |
| `REQUIRE_SUPABASE_STORE` | 선택 | `true`면 Supabase 연결 설정 없이는 서버가 시작하지 않음 |
| `NOTIFY_WEBHOOK_URL` | 선택 | 운영진 알림(새 신고·긴급 신고·학교 신청·월간 보고)을 받을 Discord·Slack 등 웹훅 주소 (HTTPS) |
| `NOTIFY_MIN_RISK` | 선택 | 알림 기준 위험도. `긴급`(기본)·`높음`·`중간`·`낮음` |
| `PUBLIC_BASE_URL` | 선택 | 알림 메시지에 붙일 사이트 주소 |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | 학생·담당 알림 사용 시 | Web Push 키 쌍. `npx web-push generate-vapid-keys` 로 만듦 |
| `VAPID_SUBJECT` | 선택 | 푸시 서비스에 알릴 연락처(`mailto:` 또는 https). 비우면 `PUBLIC_BASE_URL` |
| `DELETED_PHOTO_RETENTION_DAYS` | 선택 | 삭제한 신고의 사진을 남겨 둘 날 수(되살릴 수 있는 기간). 기본 30 |
| `KEEP_AWAKE_HOURS` | 선택 | 서버를 깨워 둘 시간(한국 시간 `시작-끝`). 기본 `7-21`, `off` 면 끔 |
| `OWNER_RESET_PASSWORD_HASH` / `OWNER_RESET_USERNAME` | 비상시만 | 총괄 비상 복구. 아래 '총괄 비상 복구'에서 씀 |
| `DATA_DIR` | 선택 | JSON·사진·백업 저장 경로(Supabase 미사용 시). 영구 디스크용 |
| `ALLOWED_ORIGINS` | 선택 | 교차 출처 허용 도메인 |
| `PORT` | 선택 | 기본 3000. 호스팅이 자동 주입 |

비밀번호 해시 만들기 (`STAFF_PASSWORD_HASH`, 교사 공용 비밀번호, 총괄 비상 복구에 씀):

```bash
node -e "console.log(require('bcryptjs').hashSync('원하는비밀번호', 12))"
```

평문 비밀번호는 코드·번들·DB·로그 어디에도 저장하지 않습니다.

### 명령어

```bash
npm run dev          # 개발 서버
npm run lint         # 타입 검사
npm run build        # 프로덕션 빌드
npm start            # 빌드 결과 실행
npm run test:risk     # 위험도 채점 검증 (OPENAI_API_KEY 있으면 실제 모델까지)
npm run test:clarify  # AI 추가 질문 검증 (〃)
npm run test:location # 위치 정규화·집계 검증 (API 호출 없음)
npm run test:filter   # 욕설 필터 검증
npm run test:report   # PDF·인쇄 문서 검증
npm run test:workorder # 작업 요청서 검증
npm run test:writing  # 신고서 작성 예시 검증
npm run test:ops      # 처리 기한·월별 통계·긴급 알림·반복 신고·확인 코드·학생 알림·계정과 세션·저장 충돌·백업 검증
npm run test:examples # 빠른 작성 예시 데이터·빈칸·학교별 예시 검증
npm run test:features # 사진으로 신고(AI 답 검사)·진짜 고쳐졌나요·소음 재기·공감 알림·내가 바꾼 학교 검증
npm run test:facility # 학교 지도·수리 작업·시설 분석·관리 지표·현황·수리 작업 요청서 검증
npm run test:e2e      # 빌드한 서버를 띄워 API 를 처음부터 끝까지 확인 (먼저 npm run build)
npm run test:e2e:supabase  # 같은 확인을 Supabase 흉내 서버로 — 서버 두 대가 동시에 쓰는 상황 포함
```

PR 을 올리면 GitHub Actions(`.github/workflows/ci.yml`)가 위 검사를 모두 돌립니다. main 에 병합하면 Render 가 바로 배포합니다.

## 프로젝트 구조

```
server.ts                        Express 서버 — 저장소, 로그인 세션·권한 확인, 알림 보내기, 서버 상태(/api/health), 라우트 등록
server/types.ts                  서버가 저장하는 자료의 형식
server/reportRules.ts            처리 상태·담당·이력·소유 확인 규칙
server/reportViews.ts            신고를 화면에 내보내는 모양(공개·내 신고·운영진용)과 공개 통계
server/routes/
  context.ts                     라우트 파일들이 함께 쓰는 저장소·권한 함수 묶음
  reports.ts                     학생·누구나: 학교 목록, 신고 목록·상세·통계·사진, 접수, 내 신고, 공감·확인·만족도·추가 설명, 현황판
  ai.ts                          AI 추가 질문, AI 요약
  accounts.ts                    운영진·교사 로그인, 계정 관리, 운영 기록
  staffReports.ts                운영진·교사 신고 관리 (처리·여러 건·합치기·메모·고친 뒤 사진·삭제·공개 보류)
  schools.ts                     학교 추가 신청, 운영진이 등록한 학교
  notifications.ts               운영진 웹훅 알림 설정
  push.ts                        학생·담당 알림 구독
  backup.ts                      백업·되돌리기, 30분마다 도는 정리(자동 백업·아침 요약·삭제 사진 정리)
  facility.ts                    학교 지도·도면, 수리 작업, 모든 학교 관리 지표
  schoolOps.ts                   알려진 문제 안내, 정기 점검
  weather.ts                     현황판 날씨
server/api/
  serverSecurity.ts              Rate Limit, 비밀번호 검증, 토큰·확인 코드, 입력 검증, 보안 헤더
  staffAuth.ts                   운영진·교사 개인 계정 규칙과 로그인 세션(해시 저장)
  pushNotify.ts                  학생·담당 알림(Web Push) — 구독 검증·문구·발송
  storeSync.ts                   서버 여러 대가 같은 문서를 덮어쓰지 않게 — 버전 확인과 재시도
  auditLog.ts                    운영 기록 항목과 이름
  backupStore.ts                 자동 백업 보관 (Supabase Storage 또는 로컬 파일)
  keepAwake.ts                   낮에 서버를 깨워 두기
  riskAnalysis.ts                위험도 채점 — 계산의 단일 출처
  reportClarify.ts               AI 추가 질문 — 판단·응답 검증·대화 세션
  reportVerify.ts                "진짜 고쳐졌나요?" — 공감 학생 확인 표 세기·다시 여는 기준
  locationStats.ts               위치 정규화와 집계 — 통계의 단일 출처
  aiSummary.ts                   AI 요약 + Prompt Injection 방어
  abuseGuard.ts                  반복 신고 기기 판단 (공개 보류 규칙)
  notify.ts                      운영진 웹훅 알림 (Discord·Slack 등)
  photoStore.ts                  신고 사진 저장 (Supabase Storage 또는 로컬 파일)
  photoDraft.ts                  사진 한 장으로 신고 초안 만들기 (지금 화면에서는 쓰지 않음)
schools.seed.json                지원 학교·위치 카탈로그
supabase/schema.sql              Supabase 테이블 생성 SQL
src/
  App.tsx                        화면 전환, API 호출, 익명 토큰 관리
  types.ts                       타입과 표시 규칙
  appUpdate.ts                   새 버전이 배포되면 새로고침 안내
  components/                    화면 (학생 신고·목록·현황판, 운영진 패널)
  data/locationRules.ts          세부 위치를 묻지 않거나 목록에서만 고르는 학교 규칙
  data/writingExamples.ts        신고서 칸에 보이는 작성 예시
  data/formExamples.ts           예시 문구와 빈칸 규칙
  hooks/                         필터 상태, 위치 통계 조회
  security/profanityFilter.ts    욕설 필터 (금지어 중앙 관리)
  utils/                         화면·서버가 함께 쓰는 계산 (처리 기한, 월별 통계, 현황판, 정기 점검,
                                 알려진 문제, 다시 고장, 아침 요약, 작업 요청서, 날씨, 소음, 사진 가리기,
                                 현황, 학교 지도, 수리 작업, 시설 분석, 관리 지표 등)
public/sw.js                     서비스 워커 — 알림 표시 전용 (페이지 캐시 안 함)
data/                            JSON 저장소·사진·백업 (Supabase 미사용 시, git 제외)
tests/ · e2e/                    단위 테스트 · 종단 간 테스트와 Supabase 흉내 서버
.github/workflows/               PR 자동 검사(ci.yml), 아침·낮 서버 깨우기(wake-up.yml)
```

## 배포

`render.yaml`이 있어 Render에서 **New → Blueprint**로 저장소를 연결하면 구성됩니다. 비밀 값은 Render 대시보드 **Environment**에 넣습니다.

| 값 | 쓰는 곳 |
|---|---|
| `OPENAI_API_KEY` | AI 기능 |
| `STAFF_PASSWORD_HASH` | 공용 관리자 계정 (아이디 `admin` 또는 비움) |
| `SCHOOL_TEACHER_PASSWORD_HASHES` | 학교별 교사 로그인 |
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY` | Supabase 저장소 |
| `NOTIFY_WEBHOOK_URL` | 운영진 알림 |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | 학생·담당 알림 |

`PUBLIC_BASE_URL`은 `render.yaml`에 `https://schoolfix.onrender.com`으로 들어 있고, 알림 속 링크에 쓰입니다. 배포가 끝나면 `/api/health`가 `{"status":"ok"}`를 돌려줍니다.

### 계정

공용 관리자 계정으로 로그인하면 **운영진 화면 → 계정 관리**에서 개인 계정을 만들 수 있습니다. 로그인은 8시간 동안 유지되고, 세션의 해시를 저장소에 두어 서버가 다시 시작돼도 이어집니다.

교사 공용 비밀번호는 학교마다 따로 둡니다. `schools.seed.json`의 학교 `id`를 키로 하는 JSON 객체에 bcrypt 해시를 넣습니다. 예: `{"cem-h":"$2b$12$..."}`. 값이 없는 학교는 교사 공용 로그인이 꺼져 있습니다. 교사는 소속 학교 신고만 처리하고, 운영진 검토 대기열과 학교 신청 메일함은 열 수 없습니다.

### 학생·담당 알림

`npx web-push generate-vapid-keys`로 만든 키 두 개를 `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`에 넣으면 "알림 켜기" 버튼이 나옵니다. iPhone·iPad는 iOS 16.4부터, Safari에서 **홈 화면에 추가**한 앱에서 알림을 받습니다.

### 서버 깨워 두기

- 서버는 한국 시간 7~21시(`KEEP_AWAKE_HOURS`)에 10분마다 자기 주소를 부릅니다. 주소는 Render가 넣어 주는 `RENDER_EXTERNAL_URL`(또는 `PUBLIC_BASE_URL`)입니다.
- GitHub Actions(`.github/workflows/wake-up.yml`)가 아침 6시 50분에 서버를 깨우고, 낮에는 14분마다 부릅니다. 부르는 주소는 저장소 변수 `SCHOOLFIX_URL`로 바꿉니다.

### 총괄 비상 복구

총괄 비밀번호를 환경 변수로 다시 정하는 방법입니다.

1. 새 비밀번호의 해시를 만듭니다: `node -e "console.log(require('bcryptjs').hashSync('새비밀번호', 12))"`
2. Render Environment에 `OWNER_RESET_PASSWORD_HASH`를 넣습니다. 다른 사람을 새 총괄로 세울 때는 그 사람의 아이디를 `OWNER_RESET_USERNAME`에 넣습니다(지금 총괄은 관리자가 됩니다).
3. 저장하면 재배포되면서 한 번 적용되고 운영 기록에 남습니다. 같은 값으로는 다시 적용되지 않습니다.

### Supabase 연결

신고, 학교 신청, 계정, 설정을 Supabase에 저장합니다.

1. Supabase에서 프로젝트를 만들고 **SQL Editor**에서 [`supabase/schema.sql`](../supabase/schema.sql)을 실행합니다. 이 파일은 여러 번 실행할 수 있고, 새 버전에서 늘어난 저장 종류도 이 파일로 추가합니다.
2. Render **Environment**에 Project URL을 `SUPABASE_URL`로, 서버 전용 Secret key(`sb_secret_...`)를 `SUPABASE_SECRET_KEY`로 넣습니다. 구형 `service_role` JWT는 `SUPABASE_SERVICE_ROLE_KEY`에 넣습니다.
3. 재배포된 뒤 `/api/health`의 `dataStore`가 `supabase`, `persistence.durable`이 `true`로 나옵니다.

- **사진**: 신고 기록과 따로 비공개 Storage 버킷(`report-photos`)에 저장합니다. 버킷은 서버가 시작할 때 만듭니다. 준비되면 `/api/health`의 `photos`가 `{ "store": "supabase", "ready": true }`로 나옵니다.
- **처음 연결할 때**: Supabase에 문서가 없는 종류만 로컬 JSON에서 한 번 가져오고, 이미 있는 문서는 덮어쓰지 않습니다.
- **시작할 때 확인**: 두 환경 변수 가운데 하나만 있거나, 테이블에 접근하지 못하거나, 문서 형식이 다르면 서버가 시작하지 않습니다. `REQUIRE_SUPABASE_STORE=true`이면 Supabase 설정이 없을 때도 시작하지 않습니다.
- **로컬 저장**: Supabase를 설정하지 않으면 `DATA_DIR`(기본 `data/`)의 JSON 파일에 저장합니다.
