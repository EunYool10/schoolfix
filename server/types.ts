/**
 * 서버 저장 형식 — 저장소(Supabase 문서 또는 data/*.json)에 들어가는 모양.
 * server.ts 와 server/routes/* 가 같이 쓴다. 화면용 모양은 src/types.ts 에 따로 있다.
 */

import type { RiskAnalysis } from "./api/riskAnalysis";
import type { StoredPhoto } from "./api/photoStore";
import type { NoiseMeasurement } from "../src/utils/noise";
import type { VerificationVote } from "./api/reportVerify";
import type { SchoolNotice } from "../src/utils/notices";
import type { InspectionItem } from "../src/utils/inspections";
import type { FacilityMap } from "../src/utils/facilityMap";
import type { WorkOrder } from "../src/utils/maintenance";

/** 층 도면·수리 사진 — 사진 저장소(photoStore.ts)에 따로 두고 id 만 남긴다 */
export type StoredMap = FacilityMap<StoredPhoto>;
export type StoredWorkOrder = WorkOrder<StoredPhoto>;

export interface SchoolCatalogEntry {
  id: string; schoolName: string; officialWebsite: string; address: string;
  highSchoolType?: "일반고" | "특성화고" | "특목고";
  supportStatus: "active" | "reviewing" | "rejected";
  verificationStatus: "official" | "needs_review";
  verifiedAt: string; sourceUrl: string;
  departments: Array<{ name: string; classesByGrade: number[] }>;
  locationTypes: Array<{ type: string; verificationStatus: string }>;
  locations: Array<{ id: string; type: string; name: string; count?: number; verificationStatus: string }>;
}

export interface StoredReport {
  id: string;
  schoolId?: string;
  schoolName?: string;
  locationId?: string | null;
  locationType?: string;
  buildingName?: string | null;
  floor?: string | null;
  department?: string | null;
  grade?: string | null;
  className?: string | null;
  roomName?: string | null;
  title?: string;
  location: string;
  /**
   * 상세 위치 — 학생이 직접 적었거나, AI 사전 확인이 학생 문장에서 그대로 발췌한 값.
   * 위치 통계는 location 과 이 값을 합쳐 집계한다. 없으면 null 이며 추측해서 채우지 않는다.
   * 기존 신고에는 이 필드가 없으며, 없으면 location 만으로 집계된다.
   */
  locationDetail?: string | null;
  category: string;
  description: string;
  /** 예전 신고의 사진 한 장 (data URL). 새 신고는 photos 를 쓴다. */
  attachmentUrl?: string | null;
  attachmentName?: string | null;
  attachmentSize?: number | null;
  /** 사진 저장소(photoStore.ts)에 따로 저장한 사진들 */
  photos?: StoredPhoto[];
  /** 운영진·교사가 올린 고친 뒤 사진 (공개. 최대 MAX_RESOLUTION_PHOTOS 장) */
  resolutionPhotos?: StoredPhoto[];
  /** 조치 예정일 "YYYY-MM-DD" (공개. 학생 화면에 "n월 n일쯤 고칠 예정" 으로 보인다) */
  plannedDate?: string | null;
  /**
   * 공개 범위. "private" 면 학교만 보는 신고 — 공개 목록·상세·통계·AI 요약에서 빠지고
   * 신고한 학생("내 신고")과 운영진·교사만 본다. 없으면 공개.
   */
  visibility?: "private" | null;
  /** 어디서 들어온 신고인지. "inspection" 이면 운영진·교사가 정기 점검에서 찾아 등록했다. 없으면 학생 신고 */
  source?: "inspection" | null;
  /** 운영진·교사끼리만 보는 내부 메모 (학생 화면·작업 요청서에는 넣지 않는다) */
  staffNotes?: StaffNote[];
  /** 학교 지도에서 운영진이 고른 위치 점 (facilityMap.ts). 없으면 지도는 확실할 때만 자동으로 잇는다 */
  mapSpotId?: string | null;
  status: "pending" | "reviewing" | "assigned" | "scheduled" | "in_progress" | "completed";
  moderationStatus?: "held" | "approved";
  moderationReason?: string | null;
  assignee?: string | null;
  resolutionNote?: string | null;
  riskAnalysis?: RiskAnalysis | null;
  riskAnalysisError?: string | null;
  /** 익명 소유 토큰의 SHA-256 해시. "내 신고" 조회에만 사용하며 절대 외부로 내보내지 않는다. */
  ownerTokenHash?: string | null;
  /** 확인 코드로 다른 기기를 연결할 때 발급한 소유 토큰들의 해시 (최근 것만 남긴다) */
  extraOwnerTokenHashes?: string[];
  /** 접수 때 한 번 보여 준 확인 코드의 해시. 예전 신고에는 없다. */
  recoveryCodeHash?: string | null;
  /** 접수한 기기 토큰의 해시. 반복 신고 판단에만 쓰며 외부로 내보내지 않는다. */
  reporterHash?: string | null;
  /** "나도 겪었어요" 를 누른 기기 토큰 해시 목록. 외부에는 개수만 내보낸다. */
  meTooHashes?: string[];
  /** 학교가 신고한 학생에게만 보여 주는 답변 (공개 처리 결과와 별개) */
  reporterReply?: string | null;
  reporterReplyAt?: string | null;
  /** 처리 완료 후 신고한 학생의 만족도 응답 */
  feedback?: { resolved: boolean; comment: string | null; at: string } | null;
  /** 상태 변경 이력 — 운영진 화면에서만 보여 준다 */
  history?: ReportHistoryEntry[];
  /** Soft Delete — 값이 있으면 모든 공개 기능에서 제외된다. */
  deletedAt?: string | null;
  /** 누가 지웠는지. 이 기능 전에 지운 신고에는 없다. */
  deletedBy?: { name: string; role: string; accountId: string | null } | null;
  deleteReason?: string | null;
  /** 신고한 학생이 나중에 덧붙인 설명 (신고한 학생과 운영진·교사만 본다) */
  followups?: ReportFollowup[];
  /** 중복 신고 합치기 — 이 신고를 합친 원래 신고 id. 값이 있으면 deletedAt 도 있다. */
  mergedInto?: string | null;
  /** 이 신고에 합쳐진 중복 신고 id. 공감 수에 더한다. */
  mergedFrom?: string[];
  /** 신고할 때 휴대폰으로 잰 소음 (숫자만. 소리는 저장하지 않는다) */
  noise?: NoiseMeasurement | null;
  /** 처리 완료 뒤 공감했던 학생들의 "진짜 고쳐졌나요?" 응답 (reportVerify.ts) */
  verifications?: VerificationVote[];
  reviewedAt?: string | null;
  assignedAt?: string | null;
  scheduledAt?: string | null;
  inProgressAt?: string | null;
  completedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ReportHistoryEntry {
  at: string;
  /** 누가 바꿨는지. 역할과, 개인 계정이면 그 이름을 남긴다. */
  actor: "staff" | "teacher" | "reporter" | "system";
  /** 개인 계정 이름 또는 공용 계정 표시. 예전 이력과 신고자 이력에는 없다. */
  actorName?: string | null;
  action: "status" | "assignee" | "reply" | "moderation" | "feedback" | "spam" | "delete" | "restore" | "followup" | "verify" | "merge" | "plan" | "photo" | "visibility" | "inspection" | "map" | "workorder";
  from?: string | null;
  to?: string | null;
}

export interface StaffNote {
  id: string;
  at: string;
  text: string;
  /** 남긴 사람의 표시 이름과 역할. 개인 계정이면 accountId 도 남겨 본인만 지울 수 있게 한다. */
  actorName: string;
  actor: "staff" | "teacher";
  accountId: string | null;
}

export interface ReportFollowup {
  id: string;
  at: string;
  text: string;
  photos: StoredPhoto[];
  /** 자동 안전성 검사에서 확인이 필요하다고 본 경우. 운영진 화면에 경고와 함께 보인다. */
  held: boolean;
  heldReason: string | null;
}

export interface SchoolApplication {
  id: string;
  schoolName: string;
  website: string;
  address: string;
  reason: string;
  requests: string;
  replyEmail: string;
  status: "new" | "reviewed";
  /** 이 신청으로 운영진이 등록한 학교 id */
  registeredSchoolId?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 운영진 화면 "알림" 탭에서 켜고 끄는 알림 종류와, 월간 보고 중복 발송 방지 기록 */
export interface NotificationSettings {
  /** 모든 새 신고(공개 보류 포함). 보류 신고는 사유·전체 내용·사진까지 보낸다. */
  allReports: boolean;
  /** 긴급 신고. 모든 신고 알림이 꺼져 있을 때와, 접수 뒤 백그라운드 채점에서 긴급으로 판정됐을 때 쓴다. */
  urgent: boolean;
  applications: boolean;
  monthly: boolean;
  /** 마지막으로 자동 발송한 월간 보고의 대상 월 "YYYY-MM" */
  lastMonthlyReport: string | null;
  /** 이미 적용한 총괄 비상 복구(OWNER_RESET_*)의 지문. 재시작할 때마다 다시 적용하지 않게 한다. */
  ownerResetApplied?: string | null;
  /** 운영진이 처리 메모·학생 답변에 넣어 쓰는 자주 쓰는 문구. 저장한 적이 없으면 기본 문구를 쓴다. */
  replyTemplates?: ReplyTemplate[];
  /** 알려진 문제 안내 (모든 학교). 학생이 그 장소를 고르면 신고 화면에 먼저 보인다. */
  notices?: SchoolNotice[];
  /** 정기 점검 항목 (모든 학교, inspections.ts) */
  inspections?: InspectionItem[];
  /** 마지막으로 아침 요약을 보낸 한국 날짜 "YYYY-MM-DD" */
  lastMorningDigest?: string | null;
  /** 학교 지도 (학교마다 하나, facilityMap.ts). 운영진이 건물·층·위치를 직접 등록한다 */
  facilityMaps?: StoredMap[];
  /** 수리 작업 (모든 학교, maintenance.ts) */
  workOrders?: StoredWorkOrder[];
}

export interface ReplyTemplate {
  id: string;
  /** note: 처리 메모(공개), reply: 신고한 학생에게만 보이는 답변 */
  kind: "note" | "reply";
  text: string;
}

/** 저장소 문서 이름 (Supabase 한 테이블의 key, 로컬에서는 data/ 의 파일) */
export type StoreKey = "reports" | "school_applications" | "custom_schools" | "blocked_reporters" | "settings" | "staff_accounts" | "staff_sessions" | "push_subscriptions" | "audit_log";
