# API

[README](../README.md)로 돌아가기 · [기능 자세히 보기](features.md) · [설치와 운영](setup.md)

학생용 API는 로그인 없이 공개입니다. 운영진·교사 기능은 HttpOnly 세션 쿠키가 필요하고, 신고를 지우는 일은 개인 계정 세션으로만 합니다.

| 메서드 | 경로 | 권한 | 설명 |
|---|---|---|---|
| GET | `/api/health` | 공개 | 상태 확인 |
| GET | `/api/schools` | 공개 | 공식 지원 학교 목록 |
| GET | `/api/schools/:schoolId/locations` | 공개 | 학교별 세부 위치(공식 확인·확인 필요) 및 유형 |
| GET | `/api/reports?schoolId=...` | 공개 | 선택 학교 신고 + 학교별 서버 통계 |
| GET | `/api/reports/location-statistics?schoolId=...` | 공개 | 선택 학교 위치별 집계 (필터: `search` `category` `risk` `status` `range`) |
| GET | `/api/reports/:id?schoolId=...` | 공개 | 선택 학교 신고 상세 |
| GET | `/api/photos/:month/:file` | 공개 (보류 신고 사진은 운영진, 추가 설명 사진·도면·수리 사진은 그 학교 운영진·교사) | 신고 첨부 사진. 삭제된 신고의 사진은 누구에게도 보이지 않음 |
| POST | `/api/school-applications` | 공개 | 학교 추가 신청 (Rate Limit) |
| POST | `/api/reports/analyze` | 공개 | AI 사전 확인 — 부족하면 질문 1개 반환 |
| POST | `/api/reports` | 공개 | 신고 등록 (소유 토큰 발급). 내용이 애매하면 `422`와 함께 질문을 반환하고 저장하지 않음. `private: true` 면 학교만 보는 신고 |
| POST | `/api/reports/mine` | 공개 | 소유 토큰으로 내 신고 조회 |
| POST | `/api/reports/recover` | 공개 (접수번호 + 확인 코드, Rate Limit) | 다른 기기에서 내 신고 불러오기 — 이 기기용 소유 토큰 발급 |
| GET | `/api/push/config` | 공개 | 학생 알림 사용 가능 여부와 공개 키 |
| POST | `/api/push/subscribe` · `/api/push/unsubscribe` | 공개 (소유 토큰·기기 토큰, Rate Limit) | 이 기기로 내 신고 알림 받기·끊기. 공감한 신고가 있는 기기면 처리 완료 때 "진짜 고쳐졌나요?" 알림도 받음 |
| POST | `/api/ai/summary` | 공개 | 요청 본문 `schoolId`에 해당하는 학교 AI 요약 (Rate Limit + 캐시) |
| GET | `/api/staff/session` | 공개 | 운영진 또는 교사 로그인 상태 확인 |
| POST | `/api/staff/login` | 아이디 + 비밀번호 | 운영진 로그인. 아이디를 비우거나 `admin`이면 공용 비밀번호 (HttpOnly 세션 쿠키, 8시간) |
| POST | `/api/staff/teacher-login` | 학교 ID + (아이디) + 비밀번호 | 교사 로그인. 아이디를 비우면 학교 공용 비밀번호 |
| POST | `/api/staff/logout` | 세션 | 로그아웃 및 세션 폐기 |
| POST | `/api/staff/me/password` | 개인 계정 세션 | 내 비밀번호 변경 (다른 기기 세션 종료) |
| GET·POST | `/api/staff/accounts` | 관리자 세션 | 개인 계정 목록·생성 |
| PATCH·DELETE | `/api/staff/accounts/:id` | 관리자 세션 (관리자 계정은 총괄만, 총괄 계정은 불가) | 이름·역할·소속 학교·비밀번호 재설정·사용 중지·삭제 |
| POST | `/api/staff/accounts/:id/owner` | 관리자 세션(총괄이 없을 때) 또는 총괄 본인 | 총괄로 지정 / 총괄 넘기기 |
| GET | `/api/staff/backup` | 관리자 세션 | 지금 상태를 JSON 으로 내려받기 (`?photos=1` 이면 사진 포함) |
| GET·POST | `/api/staff/backups` | 관리자 세션 | 보관 중인 백업 목록(자동·직접·되돌리기 직전) · 지금 백업 만들기 |
| GET | `/api/staff/backups/file?name=...` | 관리자 세션 | 보관 중인 백업 내려받기 |
| POST | `/api/staff/restore` | 총괄 세션 | 백업으로 되돌리기 (`name` 또는 파일 내용 `data`). 직전 상태는 자동 백업 |
| GET | `/api/staff/audit` | 관리자 세션 | 운영 기록 (`category`, `before`, `limit`) |
| POST | `/api/reports/:id/me-too` | 공개 (기기 토큰) | "나도 겪었어요" 추가·취소 (처리 완료된 신고에는 새로 추가할 수 없음) |
| POST | `/api/reports/:id/verify` | 공감한 기기 토큰 (Rate Limit) | "진짜 고쳐졌나요?" 👍/👎 (`fixed`). 👎 2개 이상이고 👍보다 많으면 "확인 중"으로 되돌림 |
| GET | `/api/features` | 공개 | 서버 설정에 따라 켜지는 기능 (`photoDraft`: AI 키가 있을 때) |
| POST | `/api/reports/photo-draft` | 공개 (Rate Limit) | 사진 한 장으로 신고 초안 (`photo` data URL). 저장하지 않음. 지금 화면에서는 쓰지 않음 |
| POST | `/api/reports/:id/feedback` | 소유 토큰 | 처리 완료 신고의 만족도 응답. 미해결이면 "확인 중"으로 되돌림 |
| POST | `/api/reports/:id/followups` | 소유 토큰 (Rate Limit) | 추가 설명·사진(3장) 덧붙이기. 신고한 학생과 운영진·교사만 봄 |
| GET | `/api/staff/reports?schoolId=...` | 운영진 또는 대상 학교 교사 세션 | 운영진 화면용 목록 (이력·학생 답변·반복 신고 정보 포함, 운영진은 보류 신고 포함) |
| PATCH | `/api/staff/reports/:id` | 운영진 또는 대상 학교 교사 세션 | 신고 상태·담당자·조치 예정일(`plannedDate`, 빈 값이면 지움, 보내지 않으면 그대로)·처리 메모·학생 답변 변경. 교사는 소속 학교 신고만 수정 가능. 화면을 열었을 때의 값(`base`)을 함께 보내면 고친 칸만 저장하고, 그사이 다른 사람이 같은 칸을 바꿨으면 409 |
| GET | `/api/staff/moderation?schoolId=...` | 운영진 세션 | 공개 보류된 신고(검토 대기열) |
| PATCH | `/api/staff/reports/:id/moderation?schoolId=...` | 운영진 세션 (거절은 개인 계정) | 보류 신고 승인(`approve`) 또는 거절(`reject`) |
| GET | `/api/staff/school-applications` | 운영진 세션 | 학교 신청 메일함 |
| PATCH·DELETE | `/api/staff/school-applications/:id` | 운영진 세션 | 신청 확인 표시(`mark-reviewed`·`mark-new`)·삭제 |
| DELETE | `/api/staff/reports/:id?schoolId=...` | 운영진 개인 계정 | 신고 삭제 (`reason` 필수). 처리 이력·운영 기록에 남음 |
| POST | `/api/staff/reports/:id/spam` | 운영진 개인 계정 | 장난 신고 처리 — 삭제 후 접수 기기를 30일간 검토 대상으로 지정 |
| POST | `/api/staff/reports/:id/merge?schoolId=...` | 운영진 개인 계정 | 중복 신고를 `targetId` 신고에 합침 (삭제 표시 + `mergedInto`, 공감 기기 옮김) |
| POST | `/api/staff/reports/bulk?schoolId=...` | 운영진 또는 대상 학교 교사 세션 | `ids`(최대 100건)의 `status`·`assignee` 를 한 번에 변경. 보내지 않은 항목은 그대로 |
| GET/PUT | `/api/staff/reply-templates` | 조회: 운영진·교사 / 저장: 운영진 | 자주 쓰는 문구 (`kind`: note·reply) |
| GET | `/api/staff/assignee-names?schoolId=...` | 운영진 또는 대상 학교 교사 세션 | 담당자 자동완성 (`accounts`: 이 학교를 맡을 수 있는 켜진 개인 계정 이름, `used`: 이 학교에서 써 온 다른 담당자) |
| POST | `/api/staff/reports/:id/resolution-photos?schoolId=...` | 운영진 또는 대상 학교 교사 세션 | 고친 뒤 사진 올리기 (`photos`, 신고당 3장까지, 공개) |
| DELETE | `/api/staff/reports/:id/resolution-photos/:month/:file?schoolId=...` | 운영진 또는 대상 학교 교사 세션 | 고친 뒤 사진 지우기 (저장소에서도 지움) |
| GET | `/api/board` 또는 `?schoolId=..` | 공개 (Rate Limit) | 현황판 — 모든 학교(또는 한 학교)의 이번 달 접수·고친 곳·평균 처리 일수·처리 중, 학교별 숫자, 최근 고친 곳·고치고 있는 곳 6건씩. 공개 신고만, 신고 내용·담당자·위험도 제외. 30초 캐시 |
| GET | `/api/schools/:schoolId/notices` | 공개 | 지금 걸려 있는 알려진 문제 안내 (올린 사람 이름 제외) |
| GET | `/api/weather?lat=..&lon=..` 또는 `?schoolId=..` | 공개 (Rate Limit) | 현황판 날씨 — 기기 위치(약 1km 단위) 또는 학교 주소의 시·군. 10분 캐시 |
| GET/POST | `/api/staff/notices?schoolId=...` | 운영진 또는 대상 학교 교사 세션 | 안내 목록(끝난 것 포함) / 올리기 (`locationType`(비우면 학교 전체), `place`, `text`, `until`) |
| DELETE | `/api/staff/notices/:id?schoolId=...` | 운영진 또는 대상 학교 교사 세션 | 안내 내리기 |
| POST | `/api/staff/push/subscribe` · `/api/staff/push/status` · `/api/staff/push/unsubscribe` | 개인 계정 세션 | 담당 알림 켜기·상태·끄기 (`subscription` 또는 `endpoint`, 켤 때 `digest`: 아침 요약 받을지). 끌 때 `kept: false` 면 브라우저 구독도 풀어도 됨 |
| POST | `/api/staff/push/digest-test` | 개인 계정 세션 (Rate Limit) | 지금 상태로 아침 요약을 만들어 내 기기로 보냄. 요약 문구(`text`)를 돌려줌 |
| POST | `/api/staff/reports/:id/make-private?schoolId=...` | 운영진 또는 대상 학교 교사 세션 | 공개 신고를 학교만 보기로 바꿈 (되돌릴 수 없음) |
| POST·DELETE | `/api/staff/reports/:id/notes` · `/api/staff/reports/:id/notes/:noteId` (`?schoolId=...`) | 운영진 또는 대상 학교 교사 세션 | 내부 메모 남기기(`text`, 500자)·지우기(본인 또는 관리자) |
| GET·POST | `/api/staff/inspections?schoolId=...` | 운영진 또는 대상 학교 교사 세션 | 정기 점검 목록(다음 점검일·상태 포함) / 항목 만들기 (`name`, `locationType`, `place`, `cycleDays`: 7·14·30·90·180·365) |
| PATCH·DELETE | `/api/staff/inspections/:id?schoolId=...` | 운영진 또는 대상 학교 교사 세션 | 점검 항목 고치기·지우기 |
| POST | `/api/staff/inspections/:id/check?schoolId=...` | 운영진 또는 대상 학교 교사 세션 | 점검 결과 (`result`: ok·issue, `note`, 문제면 `report`: { `category`, `title`, `private` } 로 신고 등록) |
| GET | `/api/staff/facility?schoolId=...` | 운영진 또는 대상 학교 교사 세션 | 학교 지도(도면 사진 주소 포함)·수리 작업 목록·지도를 고칠 수 있는지(`canEditMap`, 교사는 false)·학교 장소 유형과 세부 장소 |
| PUT | `/api/staff/facility-map?schoolId=...` | 운영진 세션 | 건물·층·위치 저장 (`buildings`, 화면을 열었을 때의 `baseUpdatedAt`). 그사이 다른 사람이 저장했으면 409. 남은 층의 도면은 그대로 두고 지운 층의 도면은 지움 |
| POST·DELETE | `/api/staff/facility-map/floors/:floorId/plan?schoolId=...` | 운영진 세션 | 층 도면 사진 올리기(`photo`)·지우기 |
| POST | `/api/staff/reports/:id/map-spot?schoolId=...` | 운영진 또는 대상 학교 교사 세션 | 신고의 지도 위치 직접 지정 (`spotId`, `null` 이면 지정을 지우고 자동 연결로). 처리 이력에 남음 |
| POST | `/api/staff/work-orders?schoolId=...` | 운영진 또는 대상 학교 교사 세션 | 수리 작업 만들기 (`title`, `description`, `category`, `place`, `mapSpotId`, `reportIds`, `assignee`, `vendor`, `status`, `scheduledDate`, `estimatedCost`, `actualCost`). 이은 신고의 처리 이력에 남음 |
| PATCH | `/api/staff/work-orders/:id?schoolId=...` | 운영진 또는 대상 학교 교사 세션 | 수리 작업 고치기 (보낸 칸만). `baseUpdatedAt` 이 다르면 409. 완료로 바꾸며 `completeReports: true` 면 이어진 신고도 처리 완료 (`completedReports` 로 돌려줌) |
| DELETE | `/api/staff/work-orders/:id?schoolId=...` | 운영진 개인 계정 | 수리 작업 지우기 (사진도 저장소에서 지움) |
| POST | `/api/staff/work-orders/:id/photos?schoolId=...` | 운영진 또는 대상 학교 교사 세션 | 수리 전·후 사진 (`kind`: before·after, `photos`, 4장씩) |
| DELETE | `/api/staff/work-orders/:id/photos/:month/:file?schoolId=...` | 운영진 또는 대상 학교 교사 세션 | 수리 사진 지우기 |
| GET | `/api/staff/safety-scores?periodDays=...` | 운영진 세션 | 모든 학교 관리 지표 (`periodDays`: 30·90·180·365, 기본 90). 신고·점검 기록이 있는 학교만, 없는 학교 수는 `schoolsWithoutData` |
| GET | `/api/staff/deleted-reports?schoolId=...` | 관리자 세션 | 삭제된 신고 목록 (누가·언제·왜, 사진 보관 기한) |
| POST | `/api/staff/reports/:id/restore?schoolId=...` | 관리자 세션 | 삭제한 신고 되살리기 |
| DELETE | `/api/staff/deleted-reports/:id?schoolId=...` | 관리자 개인 계정 | 영구 삭제 (글·사진을 저장소에서 완전히 지움) |
| GET·DELETE | `/api/staff/blocked-reporters` · `/api/staff/blocked-reporters/:id` | 운영진 세션 | 검토 대상 기기 목록·해제 |
| GET·POST | `/api/staff/schools` | 운영진 세션 | 화면에서 등록한 학교 목록·학교 등록 (학교 신청 승인) |
| DELETE | `/api/staff/schools/:id` | 운영진 세션 | 화면에서 등록한 학교의 지원 중지 |
| GET·PATCH | `/api/staff/notifications` | 운영진 세션 | 알림 연결 상태(웹훅 주소는 비공개)·알림 종류 설정 |
| POST | `/api/staff/notifications/test` | 운영진 세션 | 테스트 알림 발송 |
| POST | `/api/staff/notifications/monthly` | 운영진 세션 | 선택한 달의 월간 보고 즉시 발송 (`month`, 선택 `schoolId`) |

응답에는 신고자 이름·이메일·IP·내부 식별자가 포함되지 않습니다. 서버가 화이트리스트 DTO로 변환해 내보냅니다.
