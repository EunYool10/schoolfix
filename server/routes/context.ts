/**
 * 라우트 모듈이 server.ts 에서 빌려 쓰는 것들.
 *
 * 저장소·세션·사진 저장소는 server.ts 가 한 벌만 들고 있고(캐시·잠금이 하나여야 동시 저장이 안전하다),
 * 라우트 모듈은 이 상자를 받아 쓴다. 모듈 안에서 저장소를 따로 열지 않는다.
 */

import type express from "express";
import type { StaffSession } from "../api/staffAuth";
import type { AuditAction } from "../api/auditLog";
import type { IncomingPhoto, StoredPhoto } from "../api/photoStore";
import type { InspectionItem } from "../../src/utils/inspections";
import type { SchoolNotice } from "../../src/utils/notices";
import type { NotificationSettings, ReportHistoryEntry, SchoolCatalogEntry, StoredReport } from "../types";

export interface RouteContext {
  app: express.Express;

  // 학교
  findSchool(id: unknown): SchoolCatalogEntry | undefined;
  loadSchools(): SchoolCatalogEntry[];

  // 로그인·권한
  sessionOf(req: express.Request): StaffSession | null;
  /** 운영진(관리자 포함)만. 아니면 401·403 을 보내고 null */
  requireStaff(req: express.Request, res: express.Response): StaffSession | null;
  /** 운영진 또는 그 학교 교사. 아니면 401 을 보내고 null */
  requireReportManager(req: express.Request, res: express.Response, schoolId: string): StaffSession | null;
  /** 개인 계정 세션인지. 아니면 403 을 보내고 false */
  requirePersonalAccount(session: StaffSession, res: express.Response): boolean;
  historyActor(session: StaffSession): Pick<ReportHistoryEntry, "actor" | "actorName">;

  // 신고 저장소
  loadAllReports(): StoredReport[];
  saveReports(list: StoredReport[]): Promise<void>;
  withReportsLock<T>(task: () => Promise<T>): Promise<T>;
  nextReportId(latest: StoredReport[], now: Date): string;
  /** 신고가 바뀌었다 — 공개 AI 요약 캐시를 버린다 */
  reportsChanged(): void;
  /** 처리 상태를 바꾸고 이력·단계 시각을 남긴다 (단건 처리와 같은 규칙) */
  applyStatus(report: StoredReport, status: StoredReport["status"], actor: Pick<ReportHistoryEntry, "actor" | "actorName">, now: string): void;
  addHistory(report: StoredReport, entry: Omit<ReportHistoryEntry, "at">, at?: string): void;
  /** 상태가 바뀐 뒤 학생·공감 기기에 알림 (단건 처리와 같은 알림) */
  notifyStatusChange(report: StoredReport, all: StoredReport[], statusFrom: string): void;

  // 설정 문서 (안내·점검·지도·수리 작업이 같이 들어 있다)
  loadSettings(): NotificationSettings;
  saveSettings(settings: NotificationSettings): Promise<void>;
  withSettingsLock<T>(task: () => Promise<T>): Promise<T>;
  loadNotices(): SchoolNotice[];
  loadInspections(): InspectionItem[];
  /** 저장이 Supabase 키 제약 등으로 실패했을 때 보여 줄 안내 */
  storeSchemaHint: string;

  // 사진
  parseIncomingPhotos(body: Record<string, unknown>): { ok: true; photos: IncomingPhoto[] } | { ok: false; error: string };
  uploadPhotos(photos: IncomingPhoto[]): Promise<StoredPhoto[]>;
  removePhotos(photos: StoredPhoto[] | undefined): Promise<void>;

  // 운영 기록
  audit(session: StaffSession | null, action: AuditAction, target?: string | null, detail?: string | null): void;
}

/** 학교 장소 유형 목록 — 점검 항목·안내·지도 위치의 장소는 이 안에서 고른다. */
export function schoolLocationTypes(school: SchoolCatalogEntry): Set<string> {
  return new Set((school.locationTypes ?? []).map((entry) => entry.type).concat(school.locations.map((location) => location.type)));
}
