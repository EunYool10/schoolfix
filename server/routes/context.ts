/**
 * 라우트 모듈이 server.ts 에서 빌려 쓰는 것들.
 *
 * 저장소·세션·사진 저장소는 server.ts 가 한 벌만 들고 있고(캐시·잠금이 하나여야 동시 저장이 안전하다),
 * 라우트 모듈은 이 상자를 받아 쓴다. 모듈 안에서 저장소를 따로 열지 않는다.
 */

import type express from "express";
import type { SessionStore, StaffAccount, StaffSession } from "../api/staffAuth";
import type { AuditAction, AuditEntry } from "../api/auditLog";
import type { IncomingPhoto, PhotoBackend, PhotoCache, StoredPhoto } from "../api/photoStore";
import type { BlockedReporter } from "../api/abuseGuard";
import type { BackupStore } from "../api/backupStore";
import type { RiskAnalysis } from "../api/riskAnalysis";
import type { MonthlySchoolSummary } from "../api/notify";
import type { buildReportPush, PushRecord, sendPush } from "../api/pushNotify";
import type { DigestReport } from "../../src/utils/digest";
import type { InspectionItem } from "../../src/utils/inspections";
import type { SchoolNotice } from "../../src/utils/notices";
import type { ReportViews } from "../reportViews";
import type { NotificationSettings, ReplyTemplate, ReportHistoryEntry, SchoolApplication, SchoolCatalogEntry, StoreKey, StoredReport } from "../types";

/** 운영 기록을 저장하지 못하고 있을 때 관리자 화면에 보여 줄 내용 */
export interface AuditSaveStatus {
  unsaved: number;
  since: string;
  needsSchemaUpdate: boolean;
  detail: string;
  fixSql: string | null;
}

/** 신고를 화면에 내보내는 모양(toPublicReport·toStaffReport 등)도 함께 넘긴다 — server/reportViews.ts */
export interface RouteContext extends ReportViews {
  app: express.Express;

  // 학교
  findSchool(id: unknown): SchoolCatalogEntry | undefined;
  loadSchools(): SchoolCatalogEntry[];
  /** 저장소에 넣어 둔 기본 학교 목록 (schools.seed.json) */
  loadSeedSchools(): SchoolCatalogEntry[];
  /** 운영진이 화면에서 등록한 학교 */
  loadCustomSchools(): SchoolCatalogEntry[];
  saveCustomSchools(list: SchoolCatalogEntry[]): Promise<void>;
  loadSchoolApplications(): SchoolApplication[];
  saveSchoolApplications(list: SchoolApplication[]): Promise<void>;

  // 로그인·권한
  sessionOf(req: express.Request): StaffSession | null;
  /** 운영진(관리자 포함)만. 아니면 401·403 을 보내고 null */
  requireStaff(req: express.Request, res: express.Response): StaffSession | null;
  /** 관리자(총괄 포함)만. 아니면 401·403 을 보내고 null */
  requireAdmin(req: express.Request, res: express.Response): StaffSession | null;
  /** 운영진 또는 그 학교 교사. 아니면 401 을 보내고 null */
  requireReportManager(req: express.Request, res: express.Response, schoolId: string): StaffSession | null;
  /** 개인 계정 세션인지. 아니면 403 을 보내고 false */
  requirePersonalAccount(session: StaffSession, res: express.Response): boolean;
  historyActor(session: StaffSession): Pick<ReportHistoryEntry, "actor" | "actorName">;
  /** 삭제 기록에 남길 사람 */
  deletedByOf(session: StaffSession): StoredReport["deletedBy"];
  staffSessions: SessionStore;
  loadStaffAccounts(): StaffAccount[];
  saveStaffAccounts(list: StaffAccount[]): Promise<void>;
  withAccountsLock<T>(task: () => Promise<T>): Promise<T>;

  // 저장소 공통
  /** Supabase 에 저장하는지 (아니면 data/ 의 JSON 파일) */
  useSupabaseStore: boolean;
  /** 문서 하나를 읽고-고치고-쓰는 동안 다른 저장을 기다리게 한다 */
  withDocLock<T>(key: StoreKey, task: () => Promise<T>): Promise<T>;
  /** 저장이 Supabase 키 제약 등으로 실패했을 때 보여 줄 안내 */
  storeSchemaHint: string;

  // 신고 저장소
  /** 저장소 원본을 복제하지 않고 읽기만 한다. 돌려받은 신고를 고치면 안 된다. */
  readRawReports(): readonly StoredReport[];
  /** 삭제된 신고까지 전부 (복제본) */
  loadAllReports(): StoredReport[];
  /** 삭제·공개 보류를 뺀 신고 (학교만 보기 신고는 포함) */
  loadReports(): StoredReport[];
  /** 누구나 보는 신고 — 학교만 보기 신고도 뺀다 */
  loadPublicReports(): StoredReport[];
  saveReports(list: StoredReport[]): Promise<void>;
  withReportsLock<T>(task: () => Promise<T>): Promise<T>;
  nextReportId(latest: StoredReport[], now: Date): string;
  /** 신고가 바뀌었다 — 공개 AI 요약 캐시를 버린다 */
  reportsChanged(): void;
  /** 처리 상태를 바꾸고 이력·단계 시각을 남긴다 (단건 처리와 같은 규칙) */
  applyStatus(report: StoredReport, status: StoredReport["status"], actor: Pick<ReportHistoryEntry, "actor" | "actorName">, now: string): void;
  addHistory(report: StoredReport, entry: Omit<ReportHistoryEntry, "at">, at?: string): void;
  /** 같은 곳의 같은 문제 신고 수와 이전 신고 본문 (위험도 분석에 넘긴다) */
  buildRepeatContext(reports: StoredReport[], schoolId: string, location: string, category: string, excludeId?: string): { count: number; previous: string[] };
  runRiskAnalysis(description: string, location: string, category: string, repeat: { count: number; previous: string[] }): Promise<{ analysis: RiskAnalysis | null; error: string | null }>;
  /** 욕설·부적절한 사진이면 공개 보류 */
  moderateReport(title: string, description: string, images: string[]): Promise<{ hold: boolean; reason: string | null }>;
  /** 장난 신고로 처리된 기기 */
  loadBlockedReporters(): BlockedReporter[];
  saveBlockedReporters(list: BlockedReporter[]): Promise<void>;

  // 설정 문서 (알림 설정·답변 문구·안내·점검·지도·수리 작업이 같이 들어 있다)
  loadSettings(): NotificationSettings;
  saveSettings(settings: NotificationSettings): Promise<void>;
  withSettingsLock<T>(task: () => Promise<T>): Promise<T>;
  loadNotices(): SchoolNotice[];
  loadInspections(): InspectionItem[];
  loadReplyTemplates(): ReplyTemplate[];

  // 사진
  photoBackend: PhotoBackend;
  photoCache: PhotoCache;
  /** 사진 버킷을 준비한다. 실패하면 false (다음 업로드 때 다시 시도) */
  ensurePhotoBackend(): Promise<boolean>;
  parseIncomingPhotos(body: Record<string, unknown>): { ok: true; photos: IncomingPhoto[] } | { ok: false; error: string };
  uploadPhotos(photos: IncomingPhoto[]): Promise<StoredPhoto[]>;
  removePhotos(photos: StoredPhoto[] | undefined): Promise<void>;
  /** 삭제한 신고의 사진을 며칠 뒤에 지우는지 */
  deletedPhotoRetentionDays: number;

  // 알림
  /** 상태가 바뀐 뒤 학생·공감 기기에 알림 (단건 처리와 같은 알림) */
  notifyStatusChange(report: StoredReport, all: StoredReport[], statusFrom: string): void;
  notifyReporter(report: StoredReport, change: Parameters<typeof buildReportPush>[1]): void;
  notifyMergedReporters(target: StoredReport, all: StoredReport[], change: { status: { from: string; to: string }; planned?: string | null }): void;
  notifyMeTooDevices(report: StoredReport): void;
  /** 개인 계정 담당자에게 담당 알림 */
  notifyAssignee(report: StoredReport, session: StaffSession, more?: number): void;
  /** 새 신고 웹훅 알림 (긴급이면 긴급 알림도) */
  notifyNewReport(report: StoredReport, photos?: IncomingPhoto[]): void;
  publicBaseUrl(): string | null;
  summarizeMonth(month: string, schoolId?: string): MonthlySchoolSummary[];
  loadPushRecords(): PushRecord[];
  savePushRecords(list: PushRecord[]): Promise<void>;
  withPushLock<T>(task: () => Promise<T>): Promise<T>;
  /** 보내고, 만료된 구독은 지운다 */
  sendPushAndPrune(recipients: PushRecord[], message: Parameters<typeof sendPush>[1]): void;
  /** 브라우저가 들고 있는 토큰 → 저장해도 되는 해시 */
  deviceHash(token: unknown, purpose: "reporter" | "metoo"): string | null;
  digestReports(): DigestReport[];
  maybeSendMorningDigest(now?: number): Promise<void>;

  // 운영 기록
  audit(session: StaffSession | null, action: AuditAction, target?: string | null, detail?: string | null): void;
  loadAudit(): AuditEntry[];
  auditSaveStatus(): AuditSaveStatus | null;

  // 백업
  backupStore: BackupStore;
}

/** 학교 장소 유형 목록 — 점검 항목·안내·지도 위치의 장소는 이 안에서 고른다. */
export function schoolLocationTypes(school: SchoolCatalogEntry): Set<string> {
  return new Set((school.locationTypes ?? []).map((entry) => entry.type).concat(school.locations.map((location) => location.type)));
}
