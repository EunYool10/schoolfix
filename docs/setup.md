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
| `STAFF_PASSWORD_HASH` | 처음 설정 시 | 공용 운영진 계정(아이디 `admin`, 관리자 권한)의 bcrypt 해시. 개인 관리자 계정을 만든 뒤에는 지워도 됨 |
| `SCHOOL_TEACHER_PASSWORD_HASHES` | 교사 로그인 사용 시 | 학교 ID별 비밀번호 bcrypt 해시를 담은 JSON 객체 |
| `SUPABASE_URL` | 영구 저장 시 | Supabase Project URL. 아래 키와 함께 설정 |
| `SUPABASE_SECRET_KEY` | 영구 저장 시 | 서버 전용 Secret key(`sb_secret_...`). 절대 커밋하지 않음 |
| `SUPABASE_SERVICE_ROLE_KEY` | 선택 | 구형 `service_role` JWT. `SUPABASE_SECRET_KEY` 대신 쓸 때만, 둘을 동시에 설정하지 않음 |
| `SUPABASE_PHOTO_BUCKET` | 선택 | 신고 사진용 비공개 Storage 버킷 이름. 기본 `report-photos` |
| `SUPABASE_BACKUP_BUCKET` | 선택 | 자동 백업용 비공개 Storage 버킷 이름. 기본 `schoolfix-backups` (서버가 만듦) |
| `REQUIRE_SUPABASE_STORE` | 선택 | `true`면 Supabase 연결 설정 없이는 서버가 시작하지 않음 |
| `NOTIFY_WEBHOOK_URL` | 선택 | 운영진 알림(새 신고·긴급 신고·학교 신청·월간 보고)을 받을 Discord·Slack 등 웹훅 주소 (HTTPS) |
| `NOTIFY_MIN_RISK` | 선택 | 알림 기준 위험도. `긴급`(기본)·`높음`·`중간`·`낮음` |
| `PUBLIC_BASE_URL` | 선택 | 알림 메시지에 붙일 사이트 주소 |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | 학생·담당 알림 사용 시 | Web Push 키 쌍. `npx web-push generate-vapid-keys` 로 만들고, 한 번 정하면 바꾸지 않음(바꾸면 기존 구독이 끊김) |
| `VAPID_SUBJECT` | 선택 | 푸시 서비스에 알릴 연락처(`mailto:` 또는 https). 비우면 `PUBLIC_BASE_URL` |
| `DELETED_PHOTO_RETENTION_DAYS` | 선택 | 삭제한 신고의 사진을 남겨 둘 날 수(되살릴 수 있는 기간). 기본 30 |
| `KEEP_AWAKE_HOURS` | 선택 | 무료 플랜 서버가 잠들지 않게 할 시간(한국 시간 `시작-끝`). 기본 `7-21`, `off` 면 끔 |
| `OWNER_RESET_PASSWORD_HASH` / `OWNER_RESET_USERNAME` | 비상시만 | 총괄 비상 복구. 한 번 적용되면 지움 (아래 '총괄 비상 복구') |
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
npm run test:e2e      # 빌드한 서버를 띄워 API 를 처음부터 끝까지 확인 (먼저 npm run build)
npm run test:e2e:supabase  # 같은 확인을 Supabase 흉내 서버로 — 서버 두 대가 동시에 쓰는 상황 포함
```

PR 을 올리면 GitHub Actions(`.github/workflows/ci.yml`)가 위 검사를 모두 돌립니다. 빨간 X 가 뜨면 병합하지 마세요. main 에 병합하면 Render 가 바로 배포합니다.

## 프로젝트 구조

```
server.ts                        Express 서버 (라우트 전체, 날씨·현황판 포함)
server/api/
  serverSecurity.ts              Rate Limit, 비밀번호 검증, 토큰·확인 코드, 입력 검증, 보안 헤더
  staffAuth.ts                   운영진·교사 개인 계정 규칙과 로그인 세션(해시 저장)
  pushNotify.ts                  학생·담당 알림(Web Push) — 구독 검증·문구·발송
  storeSync.ts                   서버 여러 대가 같은 문서를 덮어쓰지 않게 — 버전 확인과 재시도
  auditLog.ts                    운영 기록 항목과 이름
  backupStore.ts                 자동 백업 보관 (Supabase Storage 또는 로컬 파일)
  keepAwake.ts                   무료 플랜 서버가 낮에 잠들지 않게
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
                                 알려진 문제, 다시 고장, 아침 요약, 작업 요청서, 날씨, 소음, 사진 가리기 등)
public/sw.js                     서비스 워커 — 알림 표시 전용 (페이지 캐시 안 함)
data/                            JSON 저장소·사진·백업 (Supabase 미사용 시, git 제외)
tests/ · e2e/                    단위 테스트 · 종단 간 테스트와 Supabase 흉내 서버
.github/workflows/               PR 자동 검사(ci.yml), 아침·낮 서버 깨우기(wake-up.yml)
```

## 배포

`render.yaml`이 포함되어 있어 Render에서 **New → Blueprint**로 저장소를 연결하면 구성됩니다. 비밀 값은 커밋하지 않고 Render 대시보드 **Environment**에서 입력합니다.

- `OPENAI_API_KEY`
- `STAFF_PASSWORD_HASH`, `SCHOOL_TEACHER_PASSWORD_HASHES` (예전 `ADMIN_PASSWORD_HASH` 는 더 이상 쓰지 않으니 지워도 됩니다)
- `SUPABASE_URL`, `SUPABASE_SECRET_KEY` (데이터를 영구 보관할 때, 아래 참고)
- `NOTIFY_WEBHOOK_URL` (운영진 알림을 받을 때)
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (학생 알림을 쓸 때)

`PUBLIC_BASE_URL`은 `render.yaml`에 `https://schoolfix.onrender.com`으로 들어 있습니다. Render가 배정한 실제 주소가 다르면 이 값도 바꿔야 알림 속 링크가 맞습니다. 운영진 로그인 비밀번호 해시는 다음 명령으로 생성합니다.

```bash
node -e "console.log(require('bcryptjs').hashSync('운영진비밀번호', 12))"
```

STAFF 비밀번호는 공용 관리자 계정(아이디 `admin` 또는 비움)의 비밀번호입니다. 배포 후 이 비밀번호로 로그인해 **운영진 화면 → 계정 관리**에서 사람마다 개인 계정을 만들고, 개인 관리자 계정이 생기면 `STAFF_PASSWORD_HASH`는 지워도 됩니다. 로그인 세션은 8시간 뒤 만료되며, 해시가 저장소에 남아 서버가 재시작돼도 유지됩니다.

학생 알림을 쓰려면 `npx web-push generate-vapid-keys`로 만든 키 두 개를 `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`에 넣습니다. 키가 없으면 "알림 켜기" 버튼이 나오지 않을 뿐 다른 기능은 그대로입니다. iPhone·iPad는 Safari에서 **홈 화면에 추가**한 앱에서만 알림을 받을 수 있습니다(iOS 16.4 이상).

교사 비밀번호는 학교별로 별도 발급합니다. `schools.seed.json`의 학교 `id`를 키로 하는 JSON 객체에 bcrypt 해시를 등록하세요. 예: `{"cem-h":"$2b$12$..."}`. Render 환경 변수 `SCHOOL_TEACHER_PASSWORD_HASHES`에 등록하기 전까지 해당 학교 교사 로그인은 비활성화됩니다. 교사는 소속 학교 신고의 상태·담당자·처리 메모만 관리하며, 운영진 검토 대기열과 학교 신청 메일함은 이용할 수 없습니다.

배포 후 `https://<주소>/api/health`가 `{"status":"ok"}`를 반환하면 정상입니다.

### 첫 접속 지연 줄이기 (무료 플랜)

Render 무료 플랜은 15분 동안 요청이 없으면 서버를 재우고, 다음 접속에 30~60초가 걸립니다. 그래서

- 서버가 한국 시간 7~21시(`KEEP_AWAKE_HOURS`)에는 10분마다 자기 주소를 불러 깨어 있습니다. Render 가 넣어 주는 `RENDER_EXTERNAL_URL`(또는 `PUBLIC_BASE_URL`)을 씁니다.
- GitHub Actions(`.github/workflows/wake-up.yml`)가 아침 6시 50분에 서버를 깨우고, 낮에는 14분마다 한 번 더 부릅니다. 주소가 다르면 저장소 **Settings → Secrets and variables → Actions → Variables** 에 `SCHOOLFIX_URL` 을 넣으세요.
- 밤에는 잠들게 둡니다. 무료 플랜 사용 시간은 **계정 전체에서 한 달 750시간**이라, 하루 14시간 깨어 있으면 한 달 약 440시간입니다. 같은 Render 계정에 다른 무료 서비스가 있으면 합쳐서 750시간을 넘지 않는지 Render 대시보드의 사용량을 확인하세요.
- 완전히 없애려면 유료 플랜(Starter)으로 올리면 됩니다. 그때는 `KEEP_AWAKE_HOURS=off` 로 꺼도 됩니다.

### 총괄 비상 복구

총괄이 비밀번호를 잊었거나 연락이 닿지 않으면, Render 를 관리하는 사람이 다음과 같이 합니다.

1. 새 비밀번호의 해시를 만듭니다: `node -e "console.log(require('bcryptjs').hashSync('새비밀번호', 12))"`
2. Render Environment 에 `OWNER_RESET_PASSWORD_HASH` 를 넣습니다. 다른 사람을 새 총괄로 세우려면 그 사람의 아이디를 `OWNER_RESET_USERNAME` 에 넣습니다(지금 총괄은 관리자가 됩니다).
3. 저장하면 재배포되면서 한 번 적용되고 운영 기록에 남습니다. 새 비밀번호로 로그인해 **내 비밀번호** 에서 다시 바꾼 뒤, 두 환경변수를 지우세요. 같은 값으로는 다시 적용되지 않습니다.

### Supabase로 신고 데이터 영구 보관하기

Render 배포 흐름은 그대로 유지하고, 신고 및 학교 추가 신청 데이터만 Supabase에 저장할 수 있습니다.

1. Supabase에서 프로젝트를 만들고, **SQL Editor**에서 [`supabase/schema.sql`](../supabase/schema.sql)을 실행합니다.
   - **이미 Supabase를 쓰고 있었다면** 업데이트할 때마다 이 파일을 한 번 더 실행하세요. 화면에서 등록한 학교, 검토 대상 기기, 알림 설정, 운영진 개인 계정, 로그인 세션, 학생 알림 구독, 운영 기록을 저장할 수 있도록 테이블 제약을 갱신합니다. 실행하지 않아도 서버는 시작되지만 해당 기능의 저장이 "저장하지 못했습니다" 오류로 실패합니다(로그인 세션은 메모리로만 유지됩니다).
2. Supabase 프로젝트의 **Project URL**과 서버 전용 Secret key(`sb_secret_...`)를 확인합니다. 이 키는 브라우저나 저장소에 절대 올리지 마세요. 구형 `service_role` JWT도 지원하지만 새 프로젝트에서는 Secret key를 권장합니다.
3. Render의 `schoolfix` 서비스 **Environment**에 `SUPABASE_URL`, `SUPABASE_SECRET_KEY`를 추가하고 저장합니다. `SUPABASE_SERVICE_ROLE_KEY`를 쓸 경우에는 `SUPABASE_SECRET_KEY`와 동시에 설정하지 마세요.
4. Render가 재배포된 뒤 `/api/health` 응답의 `dataStore`가 `supabase`인지 확인합니다.
5. 신고 사진은 신고 기록과 따로 **비공개 Storage 버킷**(`report-photos`, `SUPABASE_PHOTO_BUCKET`으로 변경 가능)에 저장됩니다. 서버가 시작할 때 버킷이 없으면 Secret key로 직접 만들므로 따로 할 일은 없습니다. `/api/health`의 `photos`가 `{ "store": "supabase", "ready": true }`이면 정상입니다. 버킷을 공개로 바꾸지 마세요. 공개 보류 신고의 사진은 서버가 운영진에게만 보여 줍니다.

두 환경변수는 반드시 함께 설정해야 합니다. 둘 중 하나만 있거나 테이블 접근에 실패하면 서버는 시작되지 않아 로컬 JSON 저장소로 조용히 되돌아가지 않습니다. Supabase 문서가 없을 때만 해당 종류의 로컬 JSON을 초기 가져옵니다. 이미 존재하는 문서는 자동으로 덮어쓰지 않으며, 문서 내용이 예상한 배열 형식이 아니면 서버가 시작을 거부해 잘못된 데이터 덮어쓰기를 막습니다. 배포 환경에 기존 JSON 파일이 없거나 별도 백업이 있다면 연결 전에 Supabase SQL Editor의 `schoolfix_store`에 가져오거나 운영자에게 데이터 이관을 요청해야 합니다.

**영구 저장 강제 안전장치:** Supabase 환경변수 설정 후 Render에 `REQUIRE_SUPABASE_STORE=true`를 추가하세요. 이 값이 켜져 있으면 Supabase 연결 설정이 빠진 배포는 시작되지 않습니다. 설정 전에는 `/api/health`가 `dataStore: "local-json"` 및 `persistence.durable: false`와 경고를 반환하므로 영구 저장 여부를 확인할 수 있습니다. Supabase 연결이 정상이라면 `dataStore: "supabase"`, `persistence.durable: true`가 표시됩니다.

### 무료 플랜을 쓸 때

- 15분간 요청이 없으면 잠들고, 다음 접속에 30~60초가 걸립니다. 낮 시간에는 위 '첫 접속 지연 줄이기' 설정으로 깨어 있습니다.
- Supabase 환경변수를 설정하지 않으면 기존 JSON 파일 저장소를 쓰므로 재시작·재배포 시 데이터가 초기화될 수 있습니다.

데이터를 계속 보관하려면 위 안내에 따라 Supabase를 연결하세요. 유료 플랜이라면 Supabase 대신 영구 디스크를 붙여도 됩니다. Render 서비스에 디스크(예: 마운트 경로 `/var/data`)를 추가하고 환경 변수 `DATA_DIR`을 같은 경로로 설정하면 JSON 데이터와 사진이 그 디스크에 저장됩니다.

## 알려진 제한

- **운영진 화면은 30초마다 다시 받아옵니다.** 실시간 연결(WebSocket)이 아니므로 새 신고가 화면에 나타나기까지 최대 30초가 걸립니다. 바로 알아야 하는 신고는 웹훅 알림(`NOTIFY_WEBHOOK_URL`)을 함께 쓰세요.
- **Rate Limit이 인메모리**입니다. 인스턴스를 여러 개로 늘리면 Redis 같은 공유 저장소가 필요합니다.
- **욕설 필터는 모음 삽입 우회를 잡지 못합니다.** 모음을 구분자로 허용하면 정상 문장을 오탐하므로 의도적으로 제외했습니다.
- **AI 추가 질문 대화는 서버 메모리에 있습니다.** 서버가 재시작되면 작성 중이던 추가 질문 대화는 처음부터 다시 해야 합니다. (운영진·교사 로그인 세션은 저장소에 남아 유지됩니다.)
- **확인 코드가 없는 예전 신고**는 다른 기기에서 불러올 수 없습니다. 확인 코드는 이 기능이 생긴 뒤 접수한 신고부터 발급됩니다.
- **백업 되돌리기는 계정을 바꾸지 않습니다.** 백업에는 비밀번호 해시가 없어서 계정·로그인·학생 알림 구독은 되돌리지 않습니다. 사진은 백업 파일이 아니라 사진 저장소에 있으므로, 삭제 후 보관 기간(30일)이 지나 지워진 사진은 백업으로도 돌아오지 않습니다.
- **운영 기록은 이 기능이 생긴 뒤부터** 남습니다. 그 전에 지운 신고는 '삭제된 신고'에 보이지만 누가 지웠는지는 '기록 없음'으로 나옵니다.
- **서버를 여러 대로 늘리면** 저장 충돌은 막지만, 다른 서버의 변경이 화면에 반영되기까지 최대 30초가 걸립니다(배포 중 잠깐 두 대가 도는 상황을 위한 장치입니다).
- **학생 알림은 브라우저 지원에 따라 다릅니다.** iPhone·iPad는 홈 화면에 추가한 앱에서만, 일부 브라우저(카카오톡 인앱 브라우저 등)에서는 받을 수 없습니다.
- `data/` 폴더에는 신고 내용과 사진이 저장되며 git에 포함되지 않습니다.
