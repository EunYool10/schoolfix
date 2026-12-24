import type { NoiseMeasurement } from "./utils/noise";

export type ReportStatus = "pending" | "reviewing" | "assigned" | "scheduled" | "in_progress" | "completed";

export interface SchoolDepartment {
  name: string;
  /** 공식 학교 현황에 기재된 학년별 학급 수 (실제 반 이름 목록은 아님) */
  classesByGrade: number[];
}

export interface School {
  id: string;
  schoolName: string;
  highSchoolType?: "일반고" | "특성화고" | "특목고";
  officialWebsite: string;
  address: string;
  supportStatus: "active" | "reviewing" | "rejected";
  verificationStatus: "official" | "needs_review";
  verifiedAt: string;
  sourceUrl: string;
  departments: SchoolDepartment[];
}

export interface SchoolLocation {
  id: string;
  type: string;
  name: string;
  count?: number;
  verificationStatus: "official" | "needs_review" | "user_entered";
}

export interface SchoolLocationType {
  type: string;
  verificationStatus: "official" | "needs_review" | "user_entered";
}

/**
 * 서버가 실제 DB 에서 계산한 통계 (§20).
 * 클라이언트는 이 값을 표시만 하고 다시 계산하거나 만들어내지 않는다.
 */
export interface ReportStatsResponse {
  total: number;
  byRisk: Record<string, number>;
  byCategory: Record<string, number>;
  byStatus: Record<string, number>;
  byLocation: Record<string, number>;
  unanalyzed: number;
}

/**
 * 위치 1곳의 집계 결과.
 * 모든 값은 서버가 실제 DB 의 신고에서 계산한다. 클라이언트는 표시만 한다 (§23).
 */
export interface LocationStatistic {
  name: string;
  baseLocation: string;
  reportCount: number;
  mainCategory: string | null;
  mainCategoryCount: number;
  highRiskCount: number;
  urgentCount: number;
  latestReportAt: string;
  /** 하나로 묶인 원본 표기들 (표기가 하나뿐이면 길이 1) */
  mergedFrom: string[];
}

/** GET /api/reports/location-statistics 응답 */
export interface LocationStatsResponse {
  ok: boolean;
  /** 필터를 적용한 뒤 집계 대상이 된 신고 수 */
  total: number;
  locations: LocationStatistic[];
  /** 서버가 실제로 적용한 필터 (화면이 보낸 값이 그대로 반영됐는지 확인용) */
  appliedFilters: {
    search: string;
    category: string;
    risk: string;
    status: string;
    dateRange: string;
  };
}

/** POST /api/reports/analyze 응답 — AI 사전 확인 (§13, §14) */
export interface ClarifyResponse {
  ok: boolean;
  status: "ready" | "needs_more_information";
  /** 추가 정보가 필요할 때만 값이 있다. 항상 질문 1개 (§12) */
  question: string | null;
  missingField: "location" | "problem" | "situation" | null;
  /** 대화 상태를 잇는 서버 세션 id (§15) */
  sessionId: string;
  /** 지금까지 주고받은 추가 확인 */
  turns: { question: string; answer: string }[];
  /** 학생 문장에서 실제로 확인된 상세 위치. 없으면 null (§17 — 지어내지 않는다) */
  locationDetail: string | null;
  /** 질문 한도에 도달해 추가 확인 없이 접수로 넘어가는 경우 true */
  maxTurnsReached?: boolean;
  /** AI 확인을 사용할 수 없어 그대로 접수하는 경우 true */
  skipped?: boolean;
}

/** POST /api/ai/summary 응답 */
export interface AiSummaryResponse {
  ok: boolean;
  empty?: boolean;
  cached?: boolean;
  message?: string;
  stats: ReportStatsResponse;
  summary: {
    headline: string;
    keyIssues: string[];
    recommendation: string;
    generatedAt: string;
    model: string;
  } | null;
}

// ==========================================
// 위험도 분석 (서버 riskAnalysis.ts 가 유일한 산출 주체)
// 클라이언트는 이 값을 표시만 하고 다시 계산하지 않는다.
// ==========================================
export type RiskLevel = "긴급" | "높음" | "중간" | "낮음";

export interface RiskFactors {
  immediacy: number;
  accident_probability: number;
  severity: number;
  affected_people: number;
  persistence: number;
}

export const RISK_FACTOR_LABELS: Record<keyof RiskFactors, string> = {
  immediacy: "즉시성",
  accident_probability: "사고 가능성",
  severity: "피해 정도",
  affected_people: "영향 범위",
  persistence: "지속성",
};

export interface RiskAnalysis {
  risk_level: RiskLevel;
  risk_score: number;
  base_risk_score: number;
  repeat_report_bonus: number;
  reason: string;
  risk_factors: RiskFactors;
  repeat_report_score: number;
  emergency_override: boolean;
  needs_more_info: boolean;
  needs_human_review: boolean;
  follow_up_question: string | null;
  analyzed_at: string;
  model: string;
}

export interface RiskLevelBadgeConfig {
  label: RiskLevel;
  badgeClass: string;
  dotClass: string;
  textColor: string;
}

export const RISK_LEVEL_MAP: Record<RiskLevel, RiskLevelBadgeConfig> = {
  긴급: {
    label: "긴급",
    badgeClass: "bg-rose-50 text-rose-700 border-rose-200 font-bold",
    dotClass: "bg-rose-500",
    textColor: "text-rose-700",
  },
  높음: {
    label: "높음",
    badgeClass: "bg-orange-50 text-orange-700 border-orange-200 font-bold",
    dotClass: "bg-orange-500",
    textColor: "text-orange-700",
  },
  중간: {
    label: "중간",
    badgeClass: "bg-amber-50 text-amber-800 border-amber-200 font-medium",
    dotClass: "bg-amber-500",
    textColor: "text-amber-800",
  },
  낮음: {
    label: "낮음",
    badgeClass: "bg-slate-100 text-slate-700 border-slate-200 font-medium",
    dotClass: "bg-slate-400",
    textColor: "text-slate-600",
  },
};

/**
 * 화면에서 다루는 신고 객체.
 * 서버의 공개 DTO(toPublicReport)와 1:1로 대응하며, 개인정보 필드는 존재하지 않는다.
 * 로그인을 제거했으므로 신고자 이름·이메일·계정 식별자는 수집하지도, 전달하지도 않는다.
 */
export interface SchoolReport {
  /** 접수번호 (예: REP-20260919-0001). 내부 DB 식별자가 아니라 사용자에게 안내되는 번호다. */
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
   * 상세 위치 — 학생이 직접 적었거나 AI 사전 확인이 학생 문장에서 그대로 발췌한 값.
   * 위치 통계는 location 과 이 값을 합쳐 집계한다. 없으면 null 이며 만들어내지 않는다.
   */
  locationDetail?: string | null;
  category: string;
  description: string;
  /** 첨부 사진들. 공개 보류 신고의 사진은 운영진만 열 수 있다. */
  photos?: ReportPhoto[];
  status: ReportStatus;
  moderationStatus?: "held" | "approved";
  moderationReason?: string | null;
  /** 서버가 산출한 위험도 등급 — 분석 전이면 null */
  riskLevel?: RiskLevel | null;
  riskScore?: number | null;
  riskAnalysis?: RiskAnalysis | null;
  /** 본인이 등록한 신고인지 (익명 소유 토큰으로 판별) */
  isMine?: boolean;
  /** 운영진이 다른 신고에 합친 내 신고 — 처리 상황은 원래 신고를 따른다. */
  /** title 이 null 이면 원래 신고가 "학교만 보기" 라 열어 볼 수 없다. */
  mergedInto?: { id: string; title: string | null } | null;
  assignee?: string | null;
  /** 조치 예정일 "YYYY-MM-DD" (운영진이 정하면 학생 화면에 보인다) */
  plannedDate?: string | null;
  resolutionNote?: string | null;
  /** 운영진·교사가 올린 고친 뒤 사진 */
  resolutionPhotos?: ReportPhoto[];
  /** 공개 범위. "private" 면 학교만 보는 신고 (신고한 학생의 "내 신고" 와 운영진 화면에만 있다) */
  visibility?: "public" | "private";
  /** "inspection" 이면 운영진·교사가 정기 점검에서 찾아 등록한 신고 */
  source?: "inspection" | null;
  reviewedAt?: string | null;
  assignedAt?: string | null;
  scheduledAt?: string | null;
  inProgressAt?: string | null;
  completedAt?: string | null;
  /** "나도 겪었어요" 공감 수 */
  meTooCount?: number;
  /** 신고할 때 휴대폰으로 잰 소음 (추정치, 숫자만) */
  noise?: NoiseMeasurement | null;
  /** 처리 완료 뒤 공감했던 학생들의 "진짜 고쳐졌나요?" 응답 수. 완료 상태가 아니면 null */
  verification?: { fixed: number; notFixed: number } | null;
  /** 학교가 신고한 학생에게만 보여 주는 답변 ("내 신고" 와 운영진 화면에만 있다) */
  reporterReply?: string | null;
  reporterReplyAt?: string | null;
  /** 처리 완료 후 신고한 학생의 만족도 응답 */
  feedback?: ReportFeedback | null;
  /** 신고한 학생이 덧붙인 설명 ("내 신고" 에만 있다. 사진은 운영진만 열 수 있어 장수만 온다) */
  followups?: MyFollowup[];
  createdAt: string;
  updatedAt: string;
}

export interface ReportPhoto {
  /** /api/photos/... 또는 예전 신고의 data URL */
  url: string;
  name: string | null;
  size: number | null;
}

export interface ReportFeedback {
  resolved: boolean;
  comment: string | null;
  at: string;
}

export interface ReportHistoryEntry {
  at: string;
  actor: "staff" | "teacher" | "reporter" | "system";
  /** 개인 계정 이름 또는 공용 계정 표시. 예전 이력에는 없다. */
  actorName?: string | null;
  action: "status" | "assignee" | "reply" | "moderation" | "feedback" | "spam" | "delete" | "restore" | "followup" | "verify" | "merge" | "plan" | "photo" | "visibility" | "inspection" | "map" | "workorder";
  from?: string | null;
  to?: string | null;
}

/** GET /api/staff/session — 지금 로그인한 운영진·교사 */
export interface StaffSessionInfo {
  authenticated: boolean;
  role: "staff" | "teacher" | null;
  isAdmin?: boolean;
  /** 총괄(모든 계정 위의 1인자)인지 */
  isOwner?: boolean;
  roleLabel?: string;
  name?: string;
  schoolId: string | null;
  /** 개인 계정으로 로그인했는지 (비밀번호를 직접 바꿀 수 있다) */
  hasAccount?: boolean;
  /** 개인 계정 id (공용 계정이면 null) */
  accountId?: string | null;
}

/** GET /api/staff/accounts — 관리자 화면의 계정 목록 */
export interface StaffAccountInfo {
  id: string;
  username: string;
  displayName: string;
  role: "owner" | "admin" | "staff" | "teacher";
  schoolId: string | null;
  disabled: boolean;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
}

/** GET /api/staff/reports — 운영진·교사 화면 전용 형태 */
/** 학생이 덧붙인 설명 — 신고한 학생에게 보이는 형태 */
export interface MyFollowup {
  id: string;
  at: string;
  text: string;
  photoCount: number;
}

/** 학생이 덧붙인 설명 — 운영진·교사 화면 형태 */
export interface StaffFollowup {
  id: string;
  at: string;
  text: string;
  held: boolean;
  heldReason: string | null;
  photos: ReportPhoto[];
}

/** GET /api/staff/deleted-reports */
export interface DeletedReportInfo {
  id: string;
  title: string;
  description: string;
  location: string;
  category: string;
  createdAt: string;
  deletedAt: string;
  deletedBy: { name: string; role: string; accountId: string | null } | null;
  deleteReason: string | null;
  photoCount: number;
  photosKeptUntil: string | null;
  history: ReportHistoryEntry[];
}

/** GET /api/staff/audit */
export interface AuditEntryInfo {
  id: string;
  at: string;
  action: string;
  actor: { name: string; role: string; accountId: string | null } | null;
  target: string | null;
  detail: string | null;
}

/** GET /api/staff/backups */
export interface BackupFileInfo {
  name: string;
  size: number | null;
  createdAt: string | null;
}

export interface StaffReport extends Omit<SchoolReport, "followups"> {
  followups?: StaffFollowup[];
  history: ReportHistoryEntry[];
  reporter: {
    /** 같은 기기에서 접수된 신고 수 (이 신고 포함) */
    deviceReportCount: number;
    /** 장난 신고 처리로 공개 보류 중인 기기인지 */
    blocked: boolean;
  };
  /** 처리 완료한 지 얼마 안 된 같은 곳의 같은 문제 — 다시 고장 난 곳 (운영진 화면에만) */
  recurrence?: { id: string; title: string; completedAt: string; days: number } | null;
  /** 운영진·교사끼리만 보는 내부 메모 */
  staffNotes?: StaffNote[];
  /** 학교 지도에서 직접 고른 위치 점 (없으면 장소 이름으로 자동 연결) */
  mapSpotId?: string | null;
}

export interface StaffNote {
  id: string;
  at: string;
  text: string;
  actorName: string;
  actor: "staff" | "teacher";
  accountId: string | null;
}

// 학교에서 실제 사용하는 위치 목록 (기본값: 교실)
export const SCHOOL_LOCATIONS = [
  "교실",
  "복도",
  "화장실",
  "계단",
  "급식실",
  "체육관",
  "운동장",
  "도서관",
  "특별실",
  "기타",
] as const;

// 학생이 이해하기 쉬운 문제 종류 목록
export const ISSUE_CATEGORIES = [
  "시설 고장",
  "안전 위험",
  "위생 문제",
  "환경 문제",
  "소음 문제",
  "불편 사항",
  "기타",
] as const;

export interface StatusBadgeConfig {
  label: string;
  badgeClass: string;
  dotClass: string;
  textColor: string;
}

export const STATUS_MAP: Record<ReportStatus, StatusBadgeConfig> = {
  pending: {
    label: "접수 대기",
    badgeClass: "bg-slate-100 text-slate-700 border-slate-200",
    dotClass: "bg-slate-400",
    textColor: "text-slate-700",
  },
  reviewing: {
    label: "확인 중",
    badgeClass: "bg-blue-50 text-blue-700 border-blue-200",
    dotClass: "bg-blue-500",
    textColor: "text-blue-700",
  },
  assigned: {
    label: "담당자 배정",
    badgeClass: "bg-violet-50 text-violet-700 border-violet-200",
    dotClass: "bg-violet-500",
    textColor: "text-violet-700",
  },
  scheduled: {
    label: "조치 예정",
    badgeClass: "bg-cyan-50 text-cyan-800 border-cyan-200",
    dotClass: "bg-cyan-500",
    textColor: "text-cyan-800",
  },
  in_progress: {
    label: "처리 중",
    badgeClass: "bg-amber-50 text-amber-800 border-amber-200",
    dotClass: "bg-amber-500",
    textColor: "text-amber-800",
  },
  completed: {
    label: "처리 완료",
    badgeClass: "bg-emerald-50 text-emerald-800 border-emerald-200",
    dotClass: "bg-emerald-500",
    textColor: "text-emerald-800",
  },
};

