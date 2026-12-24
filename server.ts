/**
 * SchoolFix AI — 공개형 학교 신고 서비스 백엔드
 *
 * 인증 구조
 *  - 학생 로그인 없음. 누구나 신고 등록/조회/AI 요약/PDF/인쇄 사용 가능.
 *  - "내 신고" 는 로그인 대신 신고 생성 시 발급하는 익명 소유 토큰으로 식별한다.
 *    (DB 에는 해시만 저장, 원본은 브라우저에만 존재)
 *    기기를 바꾸면 접수 때 보여 준 확인 코드로 다시 연결한다.
 *  - 운영진·교사는 공용 비밀번호 또는 개인 계정으로 로그인한다 (staffAuth.ts).
 *  - "신고 삭제" 는 관리자 비밀번호를 한 번 더 확인한 뒤 1회용 삭제 토큰을 발급한다.
 *
 * 보안은 serverSecurity.ts 에 모아 두었다.
 */

import express from "express";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import { createServer as createViteServer } from "vite";
import dotenv from "dotenv";

// 인자 없는 dotenv.config()는 .env만 읽기 때문에 README가 안내하는 .env.local이 무시된다.
dotenv.config({ path: [".env.local", ".env"] });

import {
  analyzeReportRisk,
  type RiskAnalysis,
  type RiskAnalysisInput,
} from "./server/api/riskAnalysis";
import { securityHeaders, corsPolicy, safeError } from "./server/api/serverSecurity";
import { maskProfanity } from "./src/security/profanityFilter";
import { lastNotifyResult, sendMonthlyNotification, sendNewReportNotification, sendUrgentNotification, webhookChannel, type MonthlySchoolSummary } from "./server/api/notify";
import { buildMonthlyReport, monthKey, shiftMonth } from "./src/utils/monthlyStats";
import { computeSla } from "./src/utils/sla";
import { kstToday } from "./src/utils/plannedDate";
import type { SchoolNotice } from "./src/utils/notices";
import type { InspectionItem } from "./src/utils/inspections";
import { buildMorningDigest, type DigestReport } from "./src/utils/digest";
import { decodePhotoDataUrl, localPhotoBackend, newPhotoId, PHOTO_RULES, PhotoCache, supabasePhotoBackend, type IncomingPhoto, type PhotoBackend, type StoredPhoto } from "./server/api/photoStore";
import type { BlockedReporter } from "./server/api/abuseGuard";
import {
  isAdminRole,
  normalizeUsername,
  readSessionToken,
  SessionStore,
  type StaffAccount,
  type StaffSession,
} from "./server/api/staffAuth";
import { buildAssignPush, buildDigestPush, buildReportPush, buildVerifyPush, meTooRecipientsFor, pushEnabled, recipientsFor, sendPush, staffRecipientsFor, type PushRecord } from "./server/api/pushNotify";
import { createDocLocks, nextStoreVersion, StoreConflictError } from "./server/api/storeSync";
import { keepAwakeUrl, parseKeepAwakeHours, withinKeepAwake } from "./server/api/keepAwake";
import { localBackupStore, supabaseBackupStore, type BackupStore } from "./server/api/backupStore";
import { appendAudit, MAX_AUDIT_ENTRIES, newAuditEntry, type AuditAction, type AuditEntry } from "./server/api/auditLog";
import type { NotificationSettings, ReplyTemplate, ReportHistoryEntry, SchoolApplication, SchoolCatalogEntry, StoreKey, StoredReport } from "./server/types";
import type { RouteContext } from "./server/routes/context";
import { registerFacilityRoutes } from "./server/routes/facility";
import { registerSchoolOpsRoutes } from "./server/routes/schoolOps";
import { lastWeatherProblem, registerWeatherRoutes } from "./server/routes/weather";
import { registerAccountRoutes } from "./server/routes/accounts";
import { registerBackupRoutes } from "./server/routes/backup";
import { registerPushRoutes } from "./server/routes/push";
import { registerSchoolAdminRoutes } from "./server/routes/schools";
import { registerStaffReportRoutes } from "./server/routes/staffReports";
import { registerNotificationRoutes } from "./server/routes/notifications";
import { registerReportRoutes } from "./server/routes/reports";
import { forgetAiSummary, registerAiRoutes } from "./server/routes/ai";
import { addHistory, applyStatus, reportOwnerHashes } from "./server/reportRules";
import { createReportViews, photosAsAttachments } from "./server/reportViews";

const app = express();
// 호스팅 플랫폼(Render/Railway 등)은 PORT를 주입한다. 로컬에서는 3000.
const PORT = Number(process.env.PORT) || 3000;

// Render 등 프록시 뒤에서 req.ip 가 실제 클라이언트를 가리키도록 한다 (Rate Limit 정확도).
app.set("trust proxy", 1);

app.use(securityHeaders());
app.use(corsPolicy());
// 사진 여러 장(장당 최대 5MB, base64 로 약 1.37배)을 한 번에 받을 수 있게 둔다.
app.use(express.json({ limit: "45mb" }));

// 배포 시에는 영구 디스크 마운트 경로를 DATA_DIR로 지정한다(예: /var/data).
const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), "data");
const DB_FILE = path.join(DATA_DIR, "reports_db.json");
const SCHOOL_APPLICATIONS_FILE = path.join(DATA_DIR, "school_applications.json");
const SCHOOL_CATALOG_FILE = path.join(process.cwd(), "schools.seed.json");
// 테스트 시연 데이터는 더 이상 실제 신고 목록에 노출하지 않는다.
const LEGACY_SAMPLE_REPORT_IDS = new Set([
  "REP-20260919-0001",
  "REP-20260919-0002",
  "REP-20260919-0003",
  "REP-20260919-0004",
]);

/**
 * 공식 카탈로그는 배포할 때만 바뀌므로 한 번 읽어 둔다.
 * 거의 모든 요청이 findSchool 을 거치는데, 매번 파일을 읽고 파싱하면 학교가 늘수록 느려진다.
 */
let seedSchoolsCache: SchoolCatalogEntry[] | null = null;
function loadSeedSchools(): SchoolCatalogEntry[] {
  if (seedSchoolsCache) return seedSchoolsCache;
  try {
    const parsed = JSON.parse(fs.readFileSync(SCHOOL_CATALOG_FILE, "utf-8"));
    seedSchoolsCache = Array.isArray(parsed) ? parsed : [];
    return seedSchoolsCache;
  } catch (err) {
    console.error("[schools] 학교 카탈로그 읽기 실패:", err);
    return [];
  }
}

/** 지원 학교 = 공식 카탈로그(schools.seed.json) + 운영진이 화면에서 등록한 학교 */
function loadSchools(): SchoolCatalogEntry[] {
  const seed = loadSeedSchools();
  const seedIds = new Set(seed.map((school) => school.id));
  const custom = loadCustomSchools().filter((school) => !seedIds.has(school.id));
  return [...seed, ...custom].filter((school) => school.supportStatus === "active");
}
function findSchool(id: unknown) { return typeof id === "string" ? loadSchools().find((school) => school.id === id) : undefined; }


/** 삭제한 신고의 사진을 남겨 두는 기간. 이 안에는 되살리면 사진도 돌아온다. */
const DELETED_PHOTO_RETENTION_DAYS = envNumber("DELETED_PHOTO_RETENTION_DAYS", 30);

/** 숫자 환경변수. 비었거나 숫자가 아니거나 min 보다 작으면 기본값 */
function envNumber(name: string, fallback: number, min = 0): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= min ? value : fallback;
}

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

// ---------------------------------------------------------------------------
// 저장소
// ---------------------------------------------------------------------------

// Data API 화면의 "API URL"(…/rest/v1)을 그대로 붙여넣는 경우가 많다.
// 서버가 /rest/v1 을 직접 붙이므로, 끝의 슬래시와 /rest/v1 은 떼고 프로젝트 주소만 남긴다.
const SUPABASE_URL = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "").replace(/\/rest\/v1$/i, "");
const SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY || "";
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const SUPABASE_API_KEY = SUPABASE_SECRET_KEY || SUPABASE_SERVICE_ROLE_KEY;
const useSupabaseStore = Boolean(SUPABASE_URL && SUPABASE_API_KEY);
const requireSupabaseStore = process.env.REQUIRE_SUPABASE_STORE === "true";
let cachedReports: StoredReport[] = [];
let cachedSchoolApplications: SchoolApplication[] = [];

function localReports(): StoredReport[] {
  try {
    if (fs.existsSync(DB_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, "utf-8"));
      if (Array.isArray(parsed)) {
        return parsed;
      }
    }
  } catch (err) {
    console.error("[db] reports_db.json 읽기 실패:", err);
  }
  return [];
}

function localSchoolApplications(): SchoolApplication[] {
  try {
    if (!fs.existsSync(SCHOOL_APPLICATIONS_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(SCHOOL_APPLICATIONS_FILE, "utf-8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error("[school-applications] 신청함 읽기 실패:", err);
    return [];
  }
}

class SupabaseRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function supabaseStoreRequest(pathname: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(`${SUPABASE_URL}/rest/v1/${pathname}`, {
    ...init,
    headers: {
      apikey: SUPABASE_API_KEY,
      // New sb_secret keys are API keys, not JWTs, and must not be sent as Bearer tokens.
      ...(SUPABASE_SECRET_KEY ? {} : { Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}` }),
      "Content-Type": "application/json",
      ...(init?.headers || {}),
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new SupabaseRequestError(response.status, `Supabase 저장소 요청 실패 (${response.status}): ${detail.slice(0, 300)}`);
  }
  return response;
}

const STORE_KEYS: StoreKey[] = ["reports", "school_applications", "custom_schools", "blocked_reporters", "settings", "staff_accounts", "staff_sessions", "push_subscriptions", "audit_log"];

/** 문서별로 마지막으로 읽거나 쓴 버전(updated_at). 문서가 아직 없으면 null (storeSync.ts 참고) */
const storeVersions = new Map<StoreKey, string | null>();

async function readSupabaseDocument(key: StoreKey): Promise<{ payload: unknown[] | null; updatedAt: string | null }> {
  const query = new URLSearchParams({ select: "key,payload,updated_at", key: `eq.${key}`, limit: "1" });
  const response = await supabaseStoreRequest(`schoolfix_store?${query.toString()}`);
  const rows = await response.json() as Array<{ key?: string; payload?: unknown; updated_at?: string }>;
  if (rows.length === 0) return { payload: null, updatedAt: null };
  if (rows.length !== 1 || rows[0].key !== key || !Array.isArray(rows[0].payload)) {
    throw new Error(`Supabase의 ${key} 문서 형식이 올바르지 않습니다. 기존 데이터를 덮어쓰지 않도록 시작을 중단합니다.`);
  }
  return { payload: rows[0].payload, updatedAt: rows[0].updated_at ?? null };
}

/**
 * 문서를 쓴다. 마지막으로 읽은 버전이 그대로일 때만 쓰고, 그사이 다른 서버가 바꿨으면
 * StoreConflictError 를 던진다. withDocLock 이 최신 문서를 다시 읽고 작업을 다시 실행한다.
 */
async function writeSupabaseDocument(key: StoreKey, payload: unknown): Promise<void> {
  const version = storeVersions.get(key) ?? null;
  const updatedAt = nextStoreVersion(version);
  let rows: Array<{ updated_at?: string }>;
  if (version) {
    const query = new URLSearchParams({ key: `eq.${key}`, updated_at: `eq.${version}`, select: "updated_at" });
    const response = await supabaseStoreRequest(`schoolfix_store?${query.toString()}`, {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ payload, updated_at: updatedAt }),
    });
    rows = await response.json();
    if (rows.length === 0) throw new StoreConflictError<StoreKey>(key);
  } else {
    // 문서가 아직 없을 때. 다른 서버가 먼저 만들었으면 중복 키(409)로 실패한다.
    try {
      const response = await supabaseStoreRequest("schoolfix_store?select=updated_at", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({ key, payload, updated_at: updatedAt }),
      });
      rows = await response.json();
    } catch (err) {
      if (err instanceof SupabaseRequestError && err.status === 409) throw new StoreConflictError<StoreKey>(key);
      throw err;
    }
  }
  storeVersions.set(key, rows[0]?.updated_at ?? updatedAt);
}

/** 문서마다 작업을 하나씩 실행하고, 다른 서버와 충돌하면 최신 문서를 읽어 다시 실행한다. */
const withDocLock = createDocLocks<StoreKey>((key) => refreshDocument(key));

/** 저장소에서 문서를 다시 읽어 메모리에 반영한다. */
async function refreshDocument(key: StoreKey) {
  if (!useSupabaseStore) return;
  const { payload, updatedAt } = await readSupabaseDocument(key);
  storeVersions.set(key, updatedAt);
  applyDocument(key, payload ?? []);
}

/** 저장소에서 읽은 문서를 메모리 캐시에 넣는다. */
function applyDocument(key: StoreKey, payload: unknown[]) {
  switch (key) {
    case "reports": {
      const defaultSchool = loadSchools()[0];
      cachedReports = (payload as StoredReport[])
        .filter((report) => !LEGACY_SAMPLE_REPORT_IDS.has(report.id))
        .map((report) => structuredClone(report.schoolId || !defaultSchool ? report : { ...report, schoolId: defaultSchool.id, schoolName: defaultSchool.schoolName }));
      // 다른 서버가 바꾼 신고가 들어왔으니 AI 요약 캐시를 버린다.
      forgetAiSummary();
      break;
    }
    case "school_applications": cachedSchoolApplications = (payload as SchoolApplication[]).map((item) => ({ ...item })); break;
    case "custom_schools": cachedCustomSchools = (payload as SchoolCatalogEntry[]).map((item) => structuredClone(item)); break;
    case "blocked_reporters": cachedBlockedReporters = (payload as BlockedReporter[]).map((item) => ({ ...item })); break;
    case "settings": cachedSettings = (payload as NotificationSettings[]).map((item) => ({ ...item })); break;
    case "staff_accounts": cachedStaffAccounts = (payload as StaffAccount[]).map((item) => ({ ...item })); break;
    case "staff_sessions": staffSessions.syncFromRemote(payload); break;
    case "push_subscriptions": cachedPushRecords = (payload as PushRecord[]).map((item) => ({ ...item })); break;
    case "audit_log": cachedAudit = (payload as AuditEntry[]).map((item) => ({ ...item })); break;
  }
}

/**
 * 다른 서버가 바꾼 문서를 가져온다. 버전만 가볍게 확인하고, 바뀐 문서만 다시 읽는다.
 * 배포 중 옛 서버에 들어온 신고가 새 서버 화면에 늦게라도 나타나게 한다.
 */
let syncing = false;
async function syncFromStore() {
  // Supabase 가 느려 이전 확인이 아직 끝나지 않았으면 겹쳐 돌리지 않는다.
  if (!useSupabaseStore || syncing) return;
  syncing = true;
  try {
    const response = await supabaseStoreRequest("schoolfix_store?select=key,updated_at");
    const rows = await response.json() as Array<{ key: string; updated_at: string }>;
    for (const row of rows) {
      const key = row.key as StoreKey;
      if (!STORE_KEYS.includes(key) || storeVersions.get(key) === row.updated_at) continue;
      await withDocLock(key, async () => {
        if (storeVersions.get(key) !== row.updated_at) await refreshDocument(key);
      });
    }
  } finally {
    syncing = false;
  }
}

async function initializeDataStore() {
  if (Boolean(SUPABASE_URL) !== Boolean(SUPABASE_API_KEY) || (SUPABASE_SECRET_KEY && SUPABASE_SERVICE_ROLE_KEY)) {
    throw new Error("SUPABASE_URL과 API 키를 함께 설정하고, SUPABASE_SECRET_KEY 또는 SUPABASE_SERVICE_ROLE_KEY 중 하나만 사용해야 합니다.");
  }
  if (!useSupabaseStore) {
    if (requireSupabaseStore) {
      throw new Error("REQUIRE_SUPABASE_STORE=true 이지만 Supabase 연결 정보가 없습니다. 영구 저장소 없이 서버를 시작하지 않습니다.");
    }
    if (process.env.NODE_ENV === "production") {
      console.warn("[store] 경고: 영구 저장소가 연결되지 않았습니다. Render 재시작·재배포 시 JSON 데이터가 사라질 수 있습니다. Supabase 설정 후 REQUIRE_SUPABASE_STORE=true를 설정하세요.");
    }
    console.log("[store] 로컬 JSON 파일 저장소를 사용합니다.");
    staffSessions.load(readLocalArray<StaffSession>(STAFF_SESSIONS_FILE, "staff-sessions"));
    return;
  }
  // 로컬 개발용 Supabase(CLI, http://127.0.0.1:54321)와 테스트용 흉내 서버만 http 를 허용한다.
  if (!/^https:\/\//i.test(SUPABASE_URL) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(SUPABASE_URL)) {
    throw new Error("SUPABASE_URL은 HTTPS 주소여야 합니다.");
  }
  // 대시보드 주소(supabase.com/dashboard/...)나 경로가 남은 주소는 REST 요청이 404(PGRST125)로 실패한다.
  // 원인을 알 수 있도록 시작 단계에서 바로 알려 준다.
  let supabaseUrl: URL;
  try {
    supabaseUrl = new URL(SUPABASE_URL);
  } catch {
    throw new Error("SUPABASE_URL 형식이 올바르지 않습니다. 예: https://abcd1234.supabase.co");
  }
  if (supabaseUrl.hostname === "supabase.com" || supabaseUrl.hostname.endsWith(".supabase.com")) {
    throw new Error("SUPABASE_URL에 대시보드 주소가 들어 있습니다. Project URL(예: https://abcd1234.supabase.co)을 넣어 주세요.");
  }
  if (supabaseUrl.pathname !== "/" && supabaseUrl.pathname !== "") {
    throw new Error(`SUPABASE_URL에는 경로 없이 프로젝트 주소만 넣어 주세요. 현재 경로: ${supabaseUrl.pathname} (예: https://abcd1234.supabase.co)`);
  }
  // 공개용 키(publishable / anon)를 넣으면 테이블 권한 오류(42501)로 실패한다.
  // 테이블을 anon 에 열어 주는 잘못된 "해결"로 이어지지 않도록 원인을 분명히 알려 준다.
  if (SUPABASE_SECRET_KEY && !SUPABASE_SECRET_KEY.startsWith("sb_secret_")) {
    throw new Error("SUPABASE_SECRET_KEY에는 Supabase > Project Settings > API Keys 의 Secret key(sb_secret_...)를 넣어야 합니다. Publishable key(sb_publishable_...)나 anon 키는 사용할 수 없습니다.");
  }
  if (SUPABASE_SERVICE_ROLE_KEY) {
    let role = "";
    try {
      role = JSON.parse(Buffer.from(SUPABASE_SERVICE_ROLE_KEY.split(".")[1] || "", "base64url").toString("utf-8")).role || "";
    } catch {
      // 형식을 해석할 수 없으면 서버가 실제 요청으로 확인한다.
    }
    if (role && role !== "service_role") {
      throw new Error(`SUPABASE_SERVICE_ROLE_KEY에 ${role} 키가 들어 있습니다. service_role 키 또는 SUPABASE_SECRET_KEY(sb_secret_...)를 사용해 주세요.`);
    }
  }

  const documents = await Promise.all(STORE_KEYS.map(async (key) => ({ key, ...(await readSupabaseDocument(key)) })));
  // 나중에 추가된 문서들은 처음 쓸 때 만든다. 테이블 제약(supabase/schema.sql)을 아직 갱신하지 않은
  // 배포에서도 서버가 시작은 되도록, 시작 시점에는 쓰지 않는다.
  for (const { key, payload, updatedAt } of documents) {
    storeVersions.set(key, updatedAt);
    if (key === "staff_sessions") staffSessions.load(payload ?? []);
    else if (key !== "reports" && key !== "school_applications") applyDocument(key, payload ?? []);
  }
  const remoteReports = documents.find((doc) => doc.key === "reports")?.payload ?? null;
  const remoteApplications = documents.find((doc) => doc.key === "school_applications")?.payload ?? null;
  const reports = Array.isArray(remoteReports) ? remoteReports as StoredReport[] : localReports();
  const applications = Array.isArray(remoteApplications) ? remoteApplications as SchoolApplication[] : localSchoolApplications();
  applyDocument("reports", reports);
  applyDocument("school_applications", applications);
  const realCount = cachedReports.length;

  // 첫 연결 시에는 기존 data/ JSON을 가져오고, 이후에는 Supabase를 기준 저장소로 삼습니다.
  // 다른 서버가 같은 순간 먼저 가져왔으면(충돌) 그쪽 내용을 그대로 쓴다.
  const importDocument = async (key: StoreKey, payload: unknown[]) => {
    try {
      await writeSupabaseDocument(key, payload);
    } catch (err) {
      if (!(err instanceof StoreConflictError)) throw err;
      await refreshDocument(key);
    }
  };
  if (!Array.isArray(remoteReports) || realCount !== reports.length) {
    if (!Array.isArray(remoteReports)) console.log(`[store] Supabase reports 문서가 없어 로컬 데이터 ${realCount}건을 가져옵니다.`);
    await importDocument("reports", cachedReports);
  }
  if (!Array.isArray(remoteApplications)) {
    console.log(`[store] Supabase school_applications 문서가 없어 로컬 데이터 ${applications.length}건을 가져옵니다.`);
    await importDocument("school_applications", cachedSchoolApplications);
  }
  console.log(`[store] Supabase 연결 완료: 신고 ${cachedReports.length}건, 학교 신청 ${cachedSchoolApplications.length}건`);
}

/** 저장소 원본을 복제하지 않고 읽기만 한다 — 사진 주소 확인처럼 자주 부르는 곳용. 돌려받은 신고를 고치면 안 된다. */
function readRawReports(): readonly StoredReport[] {
  return useSupabaseStore ? cachedReports : localReports();
}

function loadAllReports(): StoredReport[] {
  const stored = useSupabaseStore ? cachedReports : localReports();
  const realReports = stored.filter((report) => !LEGACY_SAMPLE_REPORT_IDS.has(report.id));
  const defaultSchool = loadSchools()[0];
  // Supabase reads come from an in-memory cache. Return detached objects so a
  // route cannot mutate the cache before its write succeeds.
  return realReports.map((report) => {
    const copy = structuredClone(report);
    return copy.schoolId || !defaultSchool ? copy : { ...copy, schoolId: defaultSchool.id, schoolName: defaultSchool.schoolName };
  });
}

/** 삭제·검토 보류된 신고는 모든 공개 경로에서 제외한다. (학교만 보는 신고는 포함 — 운영진 집계용) */
function loadReports(): StoredReport[] {
  return loadAllReports().filter((r) => !r.deletedAt && r.moderationStatus !== "held");
}

/** 누구나 보는 목록·상세·통계·AI 요약용 — 학교만 보는 신고도 뺀다. */
function loadPublicReports(): StoredReport[] {
  return loadReports().filter((r) => r.visibility !== "private");
}

function loadSchoolApplications(): SchoolApplication[] {
  const applications = useSupabaseStore ? cachedSchoolApplications : localSchoolApplications();
  return applications.map((application) => ({ ...application }));
}

// --- 운영진이 등록한 학교 / 장난 신고로 처리된 기기 -------------------------------

const CUSTOM_SCHOOLS_FILE = path.join(DATA_DIR, "custom_schools.json");
const BLOCKED_REPORTERS_FILE = path.join(DATA_DIR, "blocked_reporters.json");
const SETTINGS_FILE = path.join(DATA_DIR, "settings.json");
let cachedCustomSchools: SchoolCatalogEntry[] = [];
let cachedBlockedReporters: BlockedReporter[] = [];
/** 저장소 문서는 배열 형식이어야 하므로 설정 객체 하나를 배열에 담아 둔다. */
let cachedSettings: NotificationSettings[] = [];

function loadInspections(): InspectionItem[] {
  const saved = loadNotificationSettings().inspections;
  return Array.isArray(saved) ? saved : [];
}

function loadNotices(): SchoolNotice[] {
  const saved = loadNotificationSettings().notices;
  return Array.isArray(saved) ? saved : [];
}
const DEFAULT_REPLY_TEMPLATES: ReplyTemplate[] = [
  { id: "note-checked", kind: "note", text: "현장을 확인했습니다. 조치 일정을 정해 다시 알려 드릴게요." },
  { id: "note-vendor", kind: "note", text: "업체에 수리를 요청했습니다. 부품이 오면 바로 고칠 예정입니다." },
  { id: "note-done", kind: "note", text: "수리를 마쳤습니다. 같은 문제가 다시 생기면 새로 알려 주세요." },
  { id: "note-nofault", kind: "note", text: "현장을 확인했지만 문제를 찾지 못했습니다. 계속 불편하면 위치를 더 자세히 알려 주세요." },
  { id: "reply-thanks", kind: "reply", text: "알려 줘서 고마워요. 담당 선생님께 전달했어요." },
  { id: "reply-week", kind: "reply", text: "이번 주 안에 고칠 예정이에요. 조금만 기다려 주세요." },
  { id: "reply-wait", kind: "reply", text: "업체 수리가 필요해서 시간이 조금 걸려요. 기다려 줘서 고마워요." },
  { id: "reply-done", kind: "reply", text: "고쳤어요! 아직 불편하면 다시 알려 주세요." },
];

function loadReplyTemplates(): ReplyTemplate[] {
  const saved = loadNotificationSettings().replyTemplates;
  return Array.isArray(saved) ? saved : DEFAULT_REPLY_TEMPLATES;
}

const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = { allReports: true, urgent: true, applications: true, monthly: true, lastMonthlyReport: null };

function loadNotificationSettings(): NotificationSettings {
  const list = useSupabaseStore ? cachedSettings : readLocalArray<NotificationSettings>(SETTINGS_FILE, "settings");
  return { ...DEFAULT_NOTIFICATION_SETTINGS, ...(list[0] ?? {}) };
}

async function saveNotificationSettings(settings: NotificationSettings) {
  if (useSupabaseStore) {
    await writeSupabaseDocument("settings", [settings]);
    cachedSettings = [{ ...settings }];
    return;
  }
  writeLocalArray(SETTINGS_FILE, [settings]);
}

function readLocalArray<T>(file: string, label: string): T[] {
  try {
    if (!fs.existsSync(file)) return [];
    const parsed = JSON.parse(fs.readFileSync(file, "utf-8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error(`[${label}] 읽기 실패:`, err);
    return [];
  }
}

function writeLocalArray(file: string, data: unknown[]) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf-8");
  fs.renameSync(tmp, file);
}

/** Supabase 테이블 제약이 새 문서 종류를 아직 허용하지 않을 때 운영진에게 보여 줄 안내 */
const STORE_SCHEMA_HINT = "저장하지 못했습니다. Supabase를 쓰는 경우 supabase/schema.sql 의 최신 내용을 SQL Editor에서 한 번 실행해야 합니다.";

function loadCustomSchools(): SchoolCatalogEntry[] {
  const list = useSupabaseStore ? cachedCustomSchools : readLocalArray<SchoolCatalogEntry>(CUSTOM_SCHOOLS_FILE, "custom-schools");
  return list.map((school) => structuredClone(school));
}

async function saveCustomSchools(list: SchoolCatalogEntry[]) {
  if (useSupabaseStore) {
    await writeSupabaseDocument("custom_schools", list);
    cachedCustomSchools = list.map((school) => structuredClone(school));
    return;
  }
  writeLocalArray(CUSTOM_SCHOOLS_FILE, list);
}

function loadBlockedReporters(): BlockedReporter[] {
  const list = useSupabaseStore ? cachedBlockedReporters : readLocalArray<BlockedReporter>(BLOCKED_REPORTERS_FILE, "blocked-reporters");
  // 만료된 항목은 의미가 없으므로 읽을 때 걸러낸다.
  const now = Date.now();
  return list.filter((entry) => new Date(entry.until).getTime() > now).map((entry) => ({ ...entry }));
}

async function saveBlockedReporters(list: BlockedReporter[]) {
  if (useSupabaseStore) {
    await writeSupabaseDocument("blocked_reporters", list);
    cachedBlockedReporters = list.map((entry) => ({ ...entry }));
    return;
  }
  writeLocalArray(BLOCKED_REPORTERS_FILE, list);
}

// --- 운영진·교사 개인 계정 / 로그인 세션 / 학생 알림 구독 ---------------------------

const STAFF_ACCOUNTS_FILE = path.join(DATA_DIR, "staff_accounts.json");
const STAFF_SESSIONS_FILE = path.join(DATA_DIR, "staff_sessions.json");
const PUSH_SUBSCRIPTIONS_FILE = path.join(DATA_DIR, "push_subscriptions.json");
let cachedStaffAccounts: StaffAccount[] = [];
let cachedPushRecords: PushRecord[] = [];

function loadStaffAccounts(): StaffAccount[] {
  const list = useSupabaseStore ? cachedStaffAccounts : readLocalArray<StaffAccount>(STAFF_ACCOUNTS_FILE, "staff-accounts");
  return list.map((account) => ({ ...account }));
}

async function saveStaffAccounts(list: StaffAccount[]) {
  if (useSupabaseStore) {
    await writeSupabaseDocument("staff_accounts", list);
    cachedStaffAccounts = list.map((account) => ({ ...account }));
    return;
  }
  writeLocalArray(STAFF_ACCOUNTS_FILE, list);
}

/** 계정 목록의 "읽기 → 수정 → 저장" 을 하나씩 실행한다. 동시에 두 계정을 만들어도 한쪽이 사라지지 않게 한다. */
function withAccountsLock<T>(task: () => Promise<T>): Promise<T> {
  return withDocLock("staff_accounts", task);
}

/**
 * 로그인 세션 — 해시만 저장소에 남긴다 (staffAuth.ts).
 * 저장할 목록은 차례가 왔을 때 snapshot() 으로 다시 뜬다. 그래서 차례를 기다리는 저장이 이미 있으면
 * 하나 더 줄 세우지 않는다. 다른 서버와 충돌하면 그쪽 목록과 합친 뒤 다시 저장한다.
 */
let sessionWriteQueued = false;
const staffSessions = new SessionStore(async () => {
  if (sessionWriteQueued) return;
  sessionWriteQueued = true;
  await withDocLock("staff_sessions", async () => {
    sessionWriteQueued = false;
    const snapshot = staffSessions.snapshot();
    if (useSupabaseStore) await writeSupabaseDocument("staff_sessions", snapshot);
    else writeLocalArray(STAFF_SESSIONS_FILE, snapshot);
    staffSessions.markPersisted(snapshot);
  }).finally(() => { sessionWriteQueued = false; });
});

function loadPushRecords(): PushRecord[] {
  const list = useSupabaseStore ? cachedPushRecords : readLocalArray<PushRecord>(PUSH_SUBSCRIPTIONS_FILE, "push-subscriptions");
  return list.map((record) => ({ ...record, keys: { ...record.keys }, ownerTokenHashes: [...record.ownerTokenHashes] }));
}

async function savePushRecords(list: PushRecord[]) {
  if (useSupabaseStore) {
    await writeSupabaseDocument("push_subscriptions", list);
    cachedPushRecords = list.map((record) => ({ ...record }));
    return;
  }
  writeLocalArray(PUSH_SUBSCRIPTIONS_FILE, list);
}

function withPushLock<T>(task: () => Promise<T>): Promise<T> {
  return withDocLock("push_subscriptions", task);
}

// --- 운영 기록 (auditLog.ts) ------------------------------------------------------

const AUDIT_FILE = path.join(DATA_DIR, "audit_log.json");
let cachedAudit: AuditEntry[] = [];
/**
 * 아직 저장하지 못한 기록 (최근 것부터). 저장이 막혀도(예: Supabase 키 제약이 옛날 것) 화면에는 바로 보이고,
 * 저장이 다시 되면 한꺼번에 저장한다. 서버가 다시 시작되면 사라지므로 화면에 경고를 띄운다.
 */
let pendingAudit: AuditEntry[] = [];
let auditSaveProblem: { message: string; needsSchemaUpdate: boolean; since: string } | null = null;

/** supabase/schema.sql 의 키 제약을 지금 서버가 쓰는 문서 목록으로 바꾸는 SQL */
const STORE_KEY_CONSTRAINT_SQL = [
  "alter table public.schoolfix_store drop constraint if exists schoolfix_store_key_check;",
  "alter table public.schoolfix_store add constraint schoolfix_store_key_check",
  `  check (key in (${STORE_KEYS.map((key) => `'${key}'`).join(", ")}));`,
].join("\n");

function savedAudit(): AuditEntry[] {
  return useSupabaseStore ? cachedAudit : readLocalArray<AuditEntry>(AUDIT_FILE, "audit-log");
}

/** 저장된 기록과 아직 저장하지 못한 기록을 합쳐 최근 것부터 */
function loadAudit(): AuditEntry[] {
  const saved = savedAudit();
  const merged = pendingAudit.length ? [...pendingAudit, ...saved.filter((entry) => !pendingAudit.some((item) => item.id === entry.id))].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)) : saved;
  return merged.slice(0, MAX_AUDIT_ENTRIES).map((entry) => ({ ...entry }));
}

async function saveAudit(list: AuditEntry[]) {
  if (useSupabaseStore) {
    await writeSupabaseDocument("audit_log", list);
    cachedAudit = list.map((entry) => ({ ...entry }));
    return;
  }
  writeLocalArray(AUDIT_FILE, list);
}

/**
 * 중요한 일을 운영 기록에 남긴다. 응답을 기다리지 않는다 — 기록에 실패해도 그 일 자체는 막지 않는다.
 * actor 가 null 이면 시스템이 한 일(자동 백업 등)이다.
 */
/** 운영 기록을 저장하지 못하고 있으면 그 이유와 고치는 SQL. 저장소 응답 원문이 들어 있어 관리자에게만 보여 준다. */
function auditSaveStatus() {
  return auditSaveProblem && {
    unsaved: pendingAudit.length,
    since: auditSaveProblem.since,
    needsSchemaUpdate: auditSaveProblem.needsSchemaUpdate,
    detail: auditSaveProblem.message.slice(0, 300),
    fixSql: auditSaveProblem.needsSchemaUpdate ? STORE_KEY_CONSTRAINT_SQL : null,
  };
}

function audit(actor: StaffSession | null, action: AuditAction, target: string | null = null, detail: string | null = null) {
  const entry = newAuditEntry(action, actor ? { name: actor.name, role: actor.role, accountId: actor.accountId } : null, target, detail);
  pendingAudit = appendAudit(pendingAudit, entry);
  void flushAudit();
}

/** 아직 저장하지 못한 기록을 저장한다. 실패하면 남겨 두고 다음 기록이나 주기 확인 때 다시 시도한다. */
function flushAudit(): Promise<void> {
  return withDocLock("audit_log", async () => {
    if (pendingAudit.length === 0) return;
    const batch = pendingAudit;
    await saveAudit(loadAudit());
    pendingAudit = pendingAudit.filter((entry) => !batch.includes(entry));
    if (auditSaveProblem) console.log("[audit] 운영 기록 저장이 다시 됩니다. 밀린 기록을 저장했습니다.");
    auditSaveProblem = null;
  }).catch((err) => {
    const message = err instanceof Error ? err.message : String(err);
    const needsSchemaUpdate = err instanceof SupabaseRequestError && (message.includes("schoolfix_store_key_check") || message.includes("23514"));
    if (!auditSaveProblem || auditSaveProblem.message !== message) {
      console.error(`[audit] 운영 기록을 저장하지 못했습니다${needsSchemaUpdate ? " — Supabase SQL Editor 에서 supabase/schema.sql 을 다시 실행해야 합니다" : ""}:`, message);
    }
    auditSaveProblem = { message, needsSchemaUpdate, since: auditSaveProblem?.since ?? new Date().toISOString() };
  });
}

/**
 * 신고한 학생의 기기로 알림을 보낸다. 응답을 기다리지 않는다 — 알림 실패가 처리 저장을 막지 않는다.
 * 만료된 구독은 보낸 뒤 지운다.
 */
function notifyReporter(report: StoredReport, change: Parameters<typeof buildReportPush>[1]) {
  if (!pushEnabled()) return;
  const message = buildReportPush(report, change);
  if (!message) return;
  sendPushAndPrune(recipientsFor(loadPushRecords(), reportOwnerHashes(report)), message);
}

/**
 * 이 신고에 합쳐진 중복 신고를 한 학생에게도 처리 상태 알림을 보낸다.
 * 알림을 누르면 원래 신고가 열린다. 원래 신고의 학생 답변은 보내지 않는다.
 */
function notifyMergedReporters(target: StoredReport, all: StoredReport[], change: { status: { from: string; to: string }; planned?: string | null }) {
  if (!pushEnabled() || !target.mergedFrom?.length) return;
  const records = loadPushRecords();
  for (const dup of all) {
    if (dup.mergedInto !== target.id) continue;
    const message = buildReportPush({ id: target.id, schoolId: target.schoolId, title: dup.title }, change);
    if (message) sendPushAndPrune(recipientsFor(records, reportOwnerHashes(dup)), message);
  }
}

/**
 * 처리 완료되면 "나도 겪었어요" 를 눌렀던 기기에 "진짜 고쳐졌나요?" 를 묻는다(reportVerify.ts).
 * 신고한 기기는 따로 만족도 알림을 받으므로 뺀다.
 */
function notifyMeTooDevices(report: StoredReport) {
  if (!pushEnabled() || report.moderationStatus === "held" || !report.meTooHashes?.length) return;
  const records = loadPushRecords();
  const owners = recipientsFor(records, reportOwnerHashes(report));
  sendPushAndPrune(meTooRecipientsFor(records, report.meTooHashes, owners), buildVerifyPush(report));
}

/**
 * 담당자 알림 — 새 담당자 이름과 같은 이름의 개인 계정(켜져 있고 그 학교를 맡을 수 있는 계정)에 알린다.
 * 담당자 칸은 글자로 적는 곳이라 이름이 정확히 같을 때만 보낸다. 자기 자신을 지정한 경우는 보내지 않는다.
 */
function notifyAssignee(report: StoredReport, session: StaffSession, more = 0) {
  const name = report.assignee?.trim();
  if (!pushEnabled() || !name) return;
  const accounts = loadStaffAccounts().filter((account) => !account.disabled
    && account.displayName.trim() === name
    && account.id !== session.accountId
    && (account.role !== "teacher" || account.schoolId === report.schoolId));
  if (accounts.length === 0) return;
  sendPushAndPrune(staffRecipientsFor(loadPushRecords(), accounts.map((account) => account.id)), buildAssignPush(report, session.name, more));
}

/** 아침 요약에 넣을 신고 — 지우지 않았고 공개 보류가 아닌 것 (학교만 보는 신고 포함) */
function digestReports(): DigestReport[] {
  return loadReports().map((r) => ({
    schoolId: r.schoolId ?? null,
    status: r.status,
    assignee: r.assignee ?? null,
    riskLevel: r.riskAnalysis?.risk_level ?? null,
    createdAt: r.createdAt,
    completedAt: r.completedAt ?? null,
    plannedDate: r.plannedDate ?? null,
  }));
}

/**
 * 아침 요약 — 한국 시간 오전 8시~12시 사이에 서버가 깨어 있으면 하루 한 번 보낸다.
 * 12시가 지나도록 서버가 잠들어 있었으면 그날은 건너뛴다(오후에 "아침 요약" 이 오지 않게).
 * 보낸 날은 설정 문서에 먼저 적어서, 서버가 두 대 떠 있어도 두 번 보내지 않게 한다.
 */
let digestSentInProcess: string | null = null;
async function maybeSendMorningDigest(now = Date.now()) {
  if (!pushEnabled()) return;
  const hour = new Date(now + 9 * 60 * 60 * 1000).getUTCHours();
  if (hour < 8 || hour >= 12) return;
  const today = kstToday(now);
  if (digestSentInProcess === today || loadNotificationSettings().lastMorningDigest === today) return;
  digestSentInProcess = today;
  await withDocLock("settings", () => saveNotificationSettings({ ...loadNotificationSettings(), lastMorningDigest: today })).catch((err) => {
    console.error("[push] 아침 요약 발송 기록 저장 실패:", err instanceof Error ? err.message : err);
  });
  const records = loadPushRecords().filter((record) => record.staffAccountId && record.staffDigest !== false);
  if (records.length === 0) return;
  const reports = digestReports();
  const inspections = loadInspections();
  let sent = 0;
  for (const account of loadStaffAccounts().filter((item) => !item.disabled)) {
    const mine = records.filter((record) => record.staffAccountId === account.id);
    if (mine.length === 0) continue;
    const digest = buildMorningDigest({ name: account.displayName, schoolId: account.role === "teacher" ? account.schoolId ?? null : null }, reports, inspections, now);
    if (!digest) continue;
    sendPushAndPrune(mine, buildDigestPush(digest, today));
    sent += 1;
  }
  if (sent) console.log(`[push] 아침 요약을 ${sent}명에게 보냈습니다.`);
}

/** 알림을 보내고, 만료된 구독은 저장소에서 지운다. 응답을 기다리지 않는다. */
function sendPushAndPrune(recipients: PushRecord[], message: Parameters<typeof sendPush>[1]) {
  if (recipients.length === 0) return;
  void sendPush(recipients, message).then(async (expired) => {
    if (expired.length === 0) return;
    await withPushLock(async () => {
      await savePushRecords(loadPushRecords().filter((record) => !expired.includes(record.id)));
    });
  }).catch((err) => console.error("[push] 만료 구독 정리 실패:", err instanceof Error ? err.message : err));
}

/** 기기 토큰 → 해시. "내 신고" 소유 토큰과 섞이지 않도록 용도별 접두어를 붙인다. */
function deviceHash(token: unknown, purpose: "reporter" | "metoo"): string | null {
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return null;
  return crypto.createHash("sha256").update(`${purpose}:${token}`).digest("hex");
}

async function saveSchoolApplications(applications: SchoolApplication[]) {
  if (useSupabaseStore) {
    await writeSupabaseDocument("school_applications", applications);
    cachedSchoolApplications = applications.map((application) => structuredClone(application));
    return;
  }
  try {
    const tmp = `${SCHOOL_APPLICATIONS_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(applications, null, 2), "utf-8");
    fs.renameSync(tmp, SCHOOL_APPLICATIONS_FILE);
  } catch (err) {
    console.error("[school-applications] 신청함 저장 실패:", err);
    throw err;
  }
}

async function moderationFlagged(apiKey: string, content: Array<Record<string, unknown>>): Promise<boolean> {
  const response = await fetch("https://api.openai.com/v1/moderations", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "omni-moderation-latest", input: content }),
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`moderation status ${response.status}`);
  const result = await response.json() as { results?: Array<{ flagged?: boolean }> };
  if (!Array.isArray(result.results) || result.results.length === 0) throw new Error("moderation response missing results");
  return result.results.some((item) => item.flagged);
}

/**
 * 텍스트와 첨부 사진을 OpenAI Moderation으로 검사한다. 검사하지 못한 사진이 있으면 보류한다.
 * 사진은 한 장씩 따로 검사한다(요청 하나에 이미지 여러 장을 넣는 것을 보장하지 않는다).
 */
async function moderateReport(title: string, description: string, images: string[]) {
  const apiKey = process.env.OPENAI_API_KEY;
  const profanityDetected = maskProfanity(`${title}\n${description}`).count > 0;
  const hasImages = images.length > 0;
  if (!apiKey) {
    return { hold: profanityDetected || hasImages, reason: profanityDetected ? "부적절한 표현 자동 감지" : hasImages ? "이미지 안전성 검사 미설정" : null };
  }
  try {
    const checks = await Promise.all([
      moderationFlagged(apiKey, [{ type: "text", text: `${title}\n${description}` }]),
      ...images.map((url) => moderationFlagged(apiKey, [{ type: "image_url", image_url: { url } }])),
    ]);
    const flagged = checks.some(Boolean);
    return { hold: flagged || profanityDetected, reason: flagged ? "안전성 검사에서 검토 필요 판정" : profanityDetected ? "부적절한 표현 자동 감지" : null };
  } catch (err) {
    console.error("[moderation] 검사 실패:", err instanceof Error ? err.message : err);
    return { hold: profanityDetected || hasImages, reason: profanityDetected ? "부적절한 표현 자동 감지" : hasImages ? "이미지 안전성 검사 실패" : null };
  }
}

/**
 * 신고 목록의 "읽기 → 수정 → 저장" 구간을 한 번에 하나씩만 실행한다.
 * 저장은 전체 목록을 통째로 덮어쓰므로, 두 요청이 같은 스냅샷을 읽고 각자 저장하면
 * 먼저 저장한 쪽의 변경(새 신고·상태 변경)이 사라지고 접수번호도 중복된다.
 * 잠금 안에서는 OpenAI 호출처럼 오래 걸리는 작업을 하지 않는다.
 * 다른 서버(배포 중 옛 서버)가 그사이 목록을 바꿨으면 최신 목록을 읽어 작업을 다시 실행한다.
 */
function withReportsLock<T>(task: () => Promise<T>): Promise<T> {
  return withDocLock("reports", task);
}

async function saveReports(reports: StoredReport[]) {
  if (useSupabaseStore) {
    await writeSupabaseDocument("reports", reports);
    cachedReports = reports.map((report) => structuredClone(report));
    return;
  }
  try {
    // 임시 파일에 쓴 뒤 교체한다. 쓰기 도중 중단돼도 기존 파일이 깨지지 않는다.
    const tmp = `${DB_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(reports, null, 2), "utf-8");
    fs.renameSync(tmp, DB_FILE);
  } catch (err) {
    console.error("[db] reports_db.json 저장 실패:", err);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// 사진 저장소 — 신고 JSON 과 분리해 저장한다 (photoStore.ts)
// ---------------------------------------------------------------------------

const PHOTO_BUCKET = process.env.SUPABASE_PHOTO_BUCKET?.trim() || "report-photos";
const photoBackend: PhotoBackend = useSupabaseStore
  ? supabasePhotoBackend(SUPABASE_URL, SUPABASE_API_KEY, !SUPABASE_SECRET_KEY, PHOTO_BUCKET)
  : localPhotoBackend(path.join(DATA_DIR, "photos"));
let photoBackendReady = false;
const photoCache = new PhotoCache();

/** 버킷 준비. 실패해도 서버는 뜨고, 사진을 올릴 때 다시 시도한다. */
async function ensurePhotoBackend(): Promise<boolean> {
  if (photoBackendReady) return true;
  try {
    await photoBackend.init();
    photoBackendReady = true;
  } catch (err) {
    console.error("[photos] 사진 저장소 준비 실패:", err instanceof Error ? err.message : err);
  }
  return photoBackendReady;
}

/** 요청 본문의 사진들. 예전 화면이 보내는 attachmentUrl 한 장도 받아 준다. */
function parseIncomingPhotos(body: Record<string, unknown>): { ok: true; photos: IncomingPhoto[] } | { ok: false; error: string } {
  const raw: unknown[] = Array.isArray(body.photos)
    ? body.photos
    : body.attachmentUrl ? [{ dataUrl: body.attachmentUrl, name: body.attachmentName }] : [];
  if (raw.length > PHOTO_RULES.maxPhotos) return { ok: false, error: `사진은 ${PHOTO_RULES.maxPhotos}장까지 첨부할 수 있습니다.` };
  const photos: IncomingPhoto[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") return { ok: false, error: "첨부 사진 형식이 올바르지 않습니다." };
    const { dataUrl, name } = item as { dataUrl?: unknown; name?: unknown };
    const decoded = decodePhotoDataUrl(dataUrl);
    if (!decoded.ok) return decoded;
    photos.push({ buffer: decoded.buffer, type: decoded.type, name: typeof name === "string" ? name.trim().slice(0, 120) || null : null });
  }
  return { ok: true, photos };
}

/** 사진을 모두 올린다. 하나라도 실패하면 이미 올린 것을 지우고 실패를 돌려준다. */
async function uploadPhotos(photos: IncomingPhoto[]): Promise<StoredPhoto[]> {
  if (photos.length === 0) return [];
  if (!(await ensurePhotoBackend())) throw new Error("사진 저장소를 사용할 수 없습니다.");
  const stored: StoredPhoto[] = [];
  try {
    for (const photo of photos) {
      const id = newPhotoId(photo.type);
      await photoBackend.put(id, photo.buffer, photo.type);
      photoCache.set(id, photo.buffer);
      stored.push({ id, name: photo.name, size: photo.buffer.length, type: photo.type });
    }
    return stored;
  } catch (err) {
    await removePhotos(stored);
    throw err;
  }
}

/** 삭제·반려된 신고의 사진은 저장소에서도 지운다. 실패해도 신고 처리는 막지 않는다. */
async function removePhotos(photos: StoredPhoto[] | undefined) {
  if (!photos?.length) return;
  photos.forEach((photo) => photoCache.delete(photo.id));
  await photoBackend.remove(photos.map((photo) => photo.id)).catch((err) => {
    console.error("[photos] 사진 삭제 실패:", err instanceof Error ? err.message : err);
  });
}

// ---------------------------------------------------------------------------
// 위험도 분석 연동 (riskAnalysis.ts 가 유일한 계산 출처)
// ---------------------------------------------------------------------------

/**
 * 같은 곳의 같은 문제 신고 수와 이전 신고 본문.
 * AI 의 판단 이유는 누구나 보는 신고에 그대로 실리므로, 본문은 공개된 신고 것만 넘긴다.
 * 학교만 보는 신고는 건수로만 세고, 공개 보류 중인 신고는 세지 않는다.
 */
function buildRepeatContext(
  reports: StoredReport[],
  schoolId: string,
  location: string,
  category: string,
  excludeId?: string
): { count: number; previous: string[] } {
  const matches = reports.filter(
    (r) =>
      r.id !== excludeId &&
      r.schoolId === schoolId &&
      r.location === location &&
      r.category === category &&
      r.status !== "completed" &&
      r.moderationStatus !== "held"
  );
  const open = matches.filter((r) => r.visibility !== "private");
  return { count: matches.length, previous: open.slice(0, 3).map((r) => maskProfanity(r.description).text) };
}

async function runRiskAnalysis(
  description: string,
  location: string,
  category: string,
  repeat: { count: number; previous: string[] }
): Promise<{ analysis: RiskAnalysis | null; error: string | null }> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    return { analysis: null, error: "위험도 분석을 사용할 수 없습니다." };
  }

  const input: RiskAnalysisInput = {
    report_text: description,
    location,
    category,
    repeat_report_count: repeat.count,
    previous_reports: repeat.previous,
  };

  try {
    return { analysis: await analyzeReportRisk(input, apiKey), error: null };
  } catch (err) {
    console.error("[risk] 분석 실패:", err instanceof Error ? err.message : err);
    return { analysis: null, error: "위험도 분석에 실패했습니다." };
  }
}

// ---------------------------------------------------------------------------
// 미분석 신고 자동 채점
//
// 위험도는 접수 시점에 매겨진다. 하지만 그때 API 키가 없었거나 호출이 실패했거나,
// 시드로 주입된 신고처럼 애초에 접수 과정을 거치지 않은 건은 등급이 비어 있다.
// 관리자 화면을 없앴기 때문에 사람이 수동으로 다시 돌릴 방법도 없다.
//
// 그래서 서버가 뜬 뒤 백그라운드로 미분석 건을 하나씩 채점한다.
//  - 기동을 막지 않도록 비동기로 돌린다
//  - 건당 간격을 두어 API 를 몰아치지 않는다
//  - 실패하면 사유만 남기고 넘어가며, 다음 기동 때 다시 시도한다
// ---------------------------------------------------------------------------

const BACKFILL_DELAY_MS = 1500;
const BACKFILL_MAX_PER_RUN = 20;

/**
 * 위험도가 알림 기준 이상이면 운영진에게 웹훅으로 알린다.
 * 응답을 기다리지 않는다 — 알림이 늦거나 실패해도 신고 처리에는 영향이 없다.
 */
/** 알림 메시지에 붙일 사이트 주소. HTTPS 가 아니면 붙이지 않는다. */
function publicBaseUrl(): string | null {
  const base = process.env.PUBLIC_BASE_URL?.trim().replace(/\/+$/, "");
  return base && /^https:\/\//i.test(base) ? base : null;
}

/**
 * 새 신고 알림. "모든 신고" 알림이 켜져 있으면 공개 보류 신고까지 모두 보내고,
 * 보류 신고에는 보류 사유·전체 내용·첨부 사진을 싣는다. 꺼져 있으면 기존처럼 긴급 신고만 보낸다.
 */
function notifyNewReport(report: StoredReport, photos: IncomingPhoto[] = []) {
  if (!process.env.NOTIFY_WEBHOOK_URL) return;
  if (!loadNotificationSettings().allReports) {
    notifyIfUrgent(report);
    return;
  }
  const held = report.moderationStatus === "held";
  // 학교만 보는 신고는 Discord 등 바깥 서비스로 내용·장소·사진을 보내지 않는다. 운영진 화면에서 확인하게 한다.
  const isPrivate = report.visibility === "private";
  void sendNewReportNotification({
    schoolName: report.schoolName ?? "",
    reportId: report.id,
    title: isPrivate ? "학교만 보는 신고" : maskProfanity(report.title ?? "").text || `${report.location} ${report.category}`,
    location: isPrivate ? report.locationType ?? report.location : [report.locationType ?? report.location, report.locationDetail, report.buildingName, report.floor, report.department, report.grade ? `${report.grade}학년` : null, report.className, report.roomName].filter(Boolean).join(" · "),
    category: report.category,
    riskLevel: report.riskAnalysis?.risk_level ?? null,
    riskScore: report.riskAnalysis?.risk_score ?? null,
    description: isPrivate ? "학교만 보기로 접수된 신고입니다. 내용과 사진은 운영진 화면에서 확인하세요." : maskProfanity(report.description).text,
    held,
    heldReason: held ? report.moderationReason ?? null : null,
    // 사진은 보류 신고일 때만 파일로 올라가지만, 몇 장인지는 모든 신고 알림에 표시한다.
    attachments: isPrivate ? [] : photosAsAttachments(photos),
    link: publicBaseUrl(),
  });
}

function notifyIfUrgent(report: StoredReport) {
  const analysis = report.riskAnalysis;
  if (!analysis || !process.env.NOTIFY_WEBHOOK_URL || !loadNotificationSettings().urgent) return;
  const isPrivate = report.visibility === "private";
  void sendUrgentNotification({
    schoolName: report.schoolName ?? "",
    reportId: report.id,
    title: isPrivate ? "학교만 보는 신고" : maskProfanity(report.title ?? "").text || `${report.location} ${report.category}`,
    location: isPrivate ? report.locationType ?? report.location : [report.locationType ?? report.location, report.locationDetail, report.buildingName, report.floor, report.roomName].filter(Boolean).join(" · "),
    category: report.category,
    riskLevel: analysis.risk_level,
    riskScore: analysis.risk_score ?? null,
    description: isPrivate ? "학교만 보기로 접수된 신고입니다. 내용은 운영진 화면에서 확인하세요." : maskProfanity(report.description).text,
    held: report.moderationStatus === "held",
    link: publicBaseUrl(),
  });
}

// ---------------------------------------------------------------------------
// 월간 보고 알림
//
// 매달 초(한국 시간 1일 오전 9시 이후) 지난달 보고를 한 번 보낸다.
// 무료 플랜은 서버가 잠들 수 있으므로 "정해진 시각에 한 번" 이 아니라
// "아직 안 보냈으면 깨어 있을 때 보낸다" 로 동작한다. 보낸 달은 저장소에 기록해 중복을 막는다.
// ---------------------------------------------------------------------------

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/**
 * 새 접수번호. 날짜는 한국 시간 기준이다(UTC로 매기면 오전 9시 전 신고에 전날 날짜가 붙는다).
 * 당일 발급된 최대 일련번호 + 1 이라 삭제가 있어도 중복되지 않는다. 저장 직전의 최신 목록으로 매긴다.
 */
function nextReportId(latest: StoredReport[], now: Date): string {
  const prefix = `REP-${new Date(now.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10).replace(/-/g, "")}-`;
  const lastSerial = latest.reduce((max, r) => {
    if (!r.id.startsWith(prefix)) return max;
    const n = Number.parseInt(r.id.slice(prefix.length), 10);
    return Number.isFinite(n) && n > max ? n : max;
  }, 0);
  return `${prefix}${String(lastSerial + 1).padStart(4, "0")}`;
}
/** 저장소 기록에 실패해도 같은 프로세스에서 같은 달을 반복해 보내지 않도록 기억한다. */
let monthlySentInProcess: string | null = null;
let monthlyInFlight = false;

/** 학교별 월간 요약. 공개 보류·삭제된 신고는 제외한다. 접수나 완료가 있는 학교만 담는다. */
function summarizeMonth(month: string, schoolId?: string): MonthlySchoolSummary[] {
  const reports = loadReports().filter((r) => !schoolId || r.schoolId === schoolId);
  const bySchool = new Map<string, StoredReport[]>();
  for (const report of reports) {
    const key = report.schoolId ?? "";
    bySchool.set(key, [...(bySchool.get(key) ?? []), report]);
  }
  const summaries: MonthlySchoolSummary[] = [];
  for (const [id, list] of bySchool) {
    const inputs = list.map((r) => ({
      createdAt: r.createdAt,
      completedAt: r.completedAt,
      status: r.status,
      category: r.category,
      location: [r.locationType ?? r.location, r.locationDetail].filter(Boolean).join(" · "),
      riskLevel: r.riskAnalysis?.risk_level ?? null,
    }));
    const monthly = buildMonthlyReport(inputs, month);
    if (monthly.received === 0 && monthly.completedInMonth === 0) continue;
    summaries.push({
      schoolName: list[0]?.schoolName || findSchool(id)?.schoolName || id,
      received: monthly.received,
      completedInMonth: monthly.completedInMonth,
      completionRate: monthly.completionRate,
      avgResolutionHours: monthly.avgResolutionHours,
      completedLate: monthly.completedLate,
      overdueOpen: inputs.filter((r) => r.status !== "completed" && computeSla(r).overdue).length,
      topCategory: monthly.byCategory[0]?.[0] ?? null,
      topLocation: monthly.byLocation[0]?.[0] ?? null,
    });
  }
  return summaries.sort((a, b) => b.received - a.received);
}

async function maybeSendMonthlyReport(now = Date.now()) {
  if (!process.env.NOTIFY_WEBHOOK_URL || monthlyInFlight) return;
  const settings = loadNotificationSettings();
  if (!settings.monthly) return;
  const kst = new Date(now + KST_OFFSET_MS);
  const target = shiftMonth(monthKey(new Date(now).toISOString()) as string, -1);
  if (settings.lastMonthlyReport === target || monthlySentInProcess === target) return;
  // 1일 오전 9시 전에는 보내지 않는다. 2일 이후에 깨어났다면 바로 보낸다.
  if (kst.getUTCDate() === 1 && kst.getUTCHours() < 9) return;

  monthlyInFlight = true;
  try {
    const sent = await sendMonthlyNotification(target, summarizeMonth(target), publicBaseUrl());
    if (!sent) return;
    monthlySentInProcess = target;
    await withDocLock("settings", () => saveNotificationSettings({ ...loadNotificationSettings(), lastMonthlyReport: target })).catch((err) => {
      console.error("[notify] 월간 보고 발송 기록 저장 실패 (supabase/schema.sql 갱신 필요할 수 있음):", err instanceof Error ? err.message : err);
    });
    console.log(`[notify] ${target} 월간 보고를 보냈습니다.`);
  } finally {
    monthlyInFlight = false;
  }
}

async function backfillMissingRiskAnalysis() {
  if (!process.env.OPENAI_API_KEY) return;

  const pending = loadReports().filter((r) => !r.riskAnalysis);
  if (pending.length === 0) return;

  const targets = pending.slice(0, BACKFILL_MAX_PER_RUN);
  console.log(
    `[risk] 미분석 신고 ${pending.length}건 확인, ${targets.length}건 채점을 시작합니다.`
  );

  let done = 0;
  for (const target of targets) {
    const repeat = buildRepeatContext(
      loadReports(),
      target.schoolId ?? "cem-h",
      target.location,
      target.category,
      target.id
    );
    const { analysis, error } = await runRiskAnalysis(
      target.description,
      [target.schoolName, target.location, target.locationDetail, target.buildingName, target.floor].filter(Boolean).join(" · "),
      target.category,
      repeat
    );

    // 채점 중 다른 요청이 DB 를 바꿨을 수 있으므로 매번 다시 읽고 해당 건만 갱신한다.
    const updated = await withReportsLock(async () => {
      const all = loadAllReports();
      const idx = all.findIndex((r) => r.id === target.id);
      if (idx === -1) return false;

      if (analysis) {
        all[idx].riskAnalysis = analysis;
        all[idx].riskAnalysisError = null;
      } else {
        all[idx].riskAnalysisError = error;
      }
      await saveReports(all);
      return true;
    });
    if (!updated) continue;
    if (analysis) {
      done += 1;
      notifyIfUrgent({ ...target, riskAnalysis: analysis });
    }

    // 집합이 바뀌었으니 요약 캐시를 버린다.
    forgetAiSummary();

    await new Promise((resolve) => setTimeout(resolve, BACKFILL_DELAY_MS));
  }

  console.log(`[risk] 자동 채점 완료: ${done}/${targets.length}건`);
}

// ---------------------------------------------------------------------------
// 서버 상태 — 나머지 라우트는 server/routes/* 에 있고 아래 routeContext 에서 등록한다.
// ---------------------------------------------------------------------------

app.get("/api/health", (_req, res) => {
  const persistent = useSupabaseStore;
  res.json({
    status: "ok",
    dataStore: persistent ? "supabase" : "local-json",
    persistence: {
      durable: persistent,
      warning: persistent ? null : "영구 저장소가 연결되지 않아 서버 재시작·재배포 시 데이터가 사라질 수 있습니다.",
    },
    storedReportsCount: loadReports().length,
    // 알림이 안 올 때 로그인 없이 원인을 확인할 수 있도록 연결 여부와 마지막 전송 결과만 보여 준다.
    // 웹훅 주소는 비밀값이라 내보내지 않는다.
    notifications: {
      channel: webhookChannel(process.env.NOTIFY_WEBHOOK_URL),
      lastResult: lastNotifyResult(),
    },
    photos: { store: photoBackend.kind, ready: photoBackendReady },
    // 학생 알림(VAPID 키) 설정 여부만 알려 준다. 키 자체는 내보내지 않는다.
    studentPush: { enabled: pushEnabled() },
    // 운영 기록 저장이 막혔는지만 알려 준다 (기록 내용은 관리자 화면에서만).
    auditLog: { saving: auditSaveProblem ? "failing" : "ok", needsSchemaUpdate: Boolean(auditSaveProblem?.needsSchemaUpdate), unsaved: pendingAudit.length },
    // 현황판 날씨를 마지막으로 못 받은 이유 (바깥 날씨 서비스 상태 확인용)
    weather: { lastProblem: lastWeatherProblem() },
  });
});

// ---------------------------------------------------------------------------
// 로그인 세션과 권한 확인 (staffAuth.ts) — 로그인·계정 라우트는 server/routes/accounts.ts
// ---------------------------------------------------------------------------

/** 지금 요청의 로그인 세션. 교사 세션도 포함한다. */
function sessionOf(req: express.Request): StaffSession | null {
  return staffSessions.get(readSessionToken(req));
}

/** 운영진(관리자 포함) 세션만. 교사 세션은 null */
function staffSessionOf(req: express.Request): StaffSession | null {
  const session = sessionOf(req);
  return session && session.role !== "teacher" ? session : null;
}

function requireStaff(req: express.Request, res: express.Response): StaffSession | null {
  const session = staffSessionOf(req);
  if (session) return session;
  safeError(res, 401, "운영진 로그인이 필요합니다.");
  return null;
}

function requireAdmin(req: express.Request, res: express.Response): StaffSession | null {
  const session = requireStaff(req, res);
  if (!session) return null;
  if (isAdminRole(session.role)) return session;
  safeError(res, 403, "관리자 계정만 사용할 수 있습니다.");
  return null;
}

function requireReportManager(req: express.Request, res: express.Response, schoolId: string): StaffSession | null {
  const session = sessionOf(req);
  if (session && (session.role !== "teacher" || session.schoolId === schoolId)) return session;
  safeError(res, 401, "해당 학교의 교사 또는 운영진 로그인이 필요합니다.");
  return null;
}

/** 처리 이력에 남길 행위자 */
function historyActor(session: StaffSession): Pick<ReportHistoryEntry, "actor" | "actorName"> {
  return { actor: session.role === "teacher" ? "teacher" : "staff", actorName: session.name };
}

/**
 * 신고를 지우는 일(삭제·장난 신고 처리·검토 대기 신고 삭제·영구 삭제)은 개인 계정으로만 한다.
 * 공용 비밀번호로 지우면 누가 지웠는지 알 수 없기 때문이다.
 */
function requirePersonalAccount(session: StaffSession, res: express.Response): boolean {
  if (session.accountId) return true;
  safeError(res, 403, "신고를 지우는 일은 개인 계정으로 로그인해야 할 수 있습니다. '계정 관리'에서 내 계정을 만들어 로그인해주세요.");
  return false;
}

function deletedByOf(session: StaffSession): StoredReport["deletedBy"] {
  return { name: session.name, role: session.role, accountId: session.accountId };
}

// 백업 파일을 두는 곳 (backupStore.ts) — 백업·되돌리기 라우트는 server/routes/backup.ts

const BACKUP_BUCKET = process.env.SUPABASE_BACKUP_BUCKET?.trim() || "schoolfix-backups";
const backupStore: BackupStore = useSupabaseStore
  ? supabaseBackupStore(SUPABASE_URL, SUPABASE_API_KEY, !SUPABASE_SECRET_KEY, BACKUP_BUCKET)
  : localBackupStore(path.join(DATA_DIR, "backups"));

// ---------------------------------------------------------------------------
// 라우트 모듈 (server/routes/*) — 저장소·세션·사진 저장소는 여기서 한 벌만 들고 상자(routeContext)로 넘긴다.
// ---------------------------------------------------------------------------

const routeContext: RouteContext = {
  app,
  findSchool,
  loadSchools,
  sessionOf,
  requireStaff,
  requireReportManager,
  requirePersonalAccount,
  historyActor,
  loadAllReports,
  saveReports,
  withReportsLock,
  nextReportId,
  reportsChanged: forgetAiSummary,
  applyStatus,
  addHistory,
  notifyStatusChange: (report, all, statusFrom) => {
    const statusChange = { from: statusFrom, to: report.status };
    notifyReporter(report, { status: statusChange, reply: false, planned: null });
    notifyMergedReporters(report, all, { status: statusChange, planned: null });
    if (statusFrom !== "completed" && report.status === "completed") notifyMeTooDevices(report);
  },
  loadSettings: loadNotificationSettings,
  saveSettings: saveNotificationSettings,
  withSettingsLock: (task) => withDocLock("settings", task),
  loadNotices,
  loadInspections,
  storeSchemaHint: STORE_SCHEMA_HINT,
  parseIncomingPhotos,
  uploadPhotos,
  removePhotos,
  audit,
  // 신고를 화면에 내보내는 모양 (server/reportViews.ts)
  ...createReportViews({ loadSchools }),
  loadSeedSchools,
  loadCustomSchools,
  saveCustomSchools,
  loadSchoolApplications,
  saveSchoolApplications,
  requireAdmin,
  deletedByOf,
  staffSessions,
  loadStaffAccounts,
  saveStaffAccounts,
  withAccountsLock,
  useSupabaseStore,
  withDocLock,
  readRawReports,
  loadReports,
  loadPublicReports,
  buildRepeatContext,
  runRiskAnalysis,
  moderateReport,
  loadBlockedReporters,
  saveBlockedReporters,
  loadReplyTemplates,
  photoBackend,
  photoCache,
  ensurePhotoBackend,
  deletedPhotoRetentionDays: DELETED_PHOTO_RETENTION_DAYS,
  notifyReporter,
  notifyMergedReporters,
  notifyMeTooDevices,
  notifyAssignee,
  notifyNewReport,
  publicBaseUrl,
  summarizeMonth,
  loadPushRecords,
  savePushRecords,
  withPushLock,
  sendPushAndPrune,
  deviceHash,
  digestReports,
  maybeSendMorningDigest,
  loadAudit,
  auditSaveStatus,
  backupStore,
};

// 등록 순서가 곧 Express 가 경로를 맞춰 보는 순서다. 아래 404 처리보다 먼저 모두 등록한다.
registerAccountRoutes(routeContext);
const { runMaintenance } = registerBackupRoutes(routeContext);
registerPushRoutes(routeContext);
registerSchoolAdminRoutes(routeContext);
registerStaffReportRoutes(routeContext);
registerNotificationRoutes(routeContext);
registerReportRoutes(routeContext);
registerSchoolOpsRoutes(routeContext);
registerWeatherRoutes(routeContext);
registerFacilityRoutes(routeContext);
registerAiRoutes(routeContext);

// 정의되지 않은 API 경로는 여기서 끝낸다.
// 이 핸들러가 없으면 프로덕션의 SPA fallback(app.get("*"))이 /api/* 요청까지 받아
// 존재하지 않는 엔드포인트가 200과 함께 index.html 을 돌려준다.
// 제거된 구 인증 API가 살아 있는 것처럼 보이고, 클라이언트는 JSON 대신 HTML 을 받게 된다.
app.use("/api", (_req, res) => {
  res.status(404).json({ ok: false, error: "요청한 API를 찾을 수 없습니다." });
});

// ---------------------------------------------------------------------------

/**
 * 총괄 비상 복구 — 총괄이 비밀번호를 잊었거나 연락이 닿지 않을 때, Render 환경변수로 한 번만 적용한다.
 *  - OWNER_RESET_PASSWORD_HASH: 새 비밀번호의 bcrypt 해시 (필수)
 *  - OWNER_RESET_USERNAME: 이 계정을 새 총괄로 만든다 (선택. 비우면 지금 총괄의 비밀번호만 바꾼다)
 * 같은 값으로는 한 번만 적용한다(설정 문서에 지문을 남긴다). 적용 뒤에는 환경변수를 지운다.
 * Render 환경변수를 바꿀 수 있는 사람만 쓸 수 있으므로, 서버를 운영하는 사람의 마지막 수단이다.
 */
async function applyOwnerReset() {
  const hash = process.env.OWNER_RESET_PASSWORD_HASH?.trim();
  if (!hash) return;
  if (!/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(hash)) {
    console.error("[owner-reset] OWNER_RESET_PASSWORD_HASH 는 bcrypt 해시여야 합니다. 적용하지 않았습니다.");
    return;
  }
  const username = normalizeUsername(process.env.OWNER_RESET_USERNAME);
  const fingerprint = crypto.createHash("sha256").update(`${username}:${hash}`).digest("hex");
  if (loadNotificationSettings().ownerResetApplied === fingerprint) return;

  const result = await withAccountsLock(async () => {
    const list = loadStaffAccounts();
    const current = list.find((item) => item.role === "owner") ?? null;
    const target = username ? list.find((item) => item.username === username) ?? null : current;
    if (!target) return null;
    const now = new Date().toISOString();
    const previous = current && current.id !== target.id ? current : null;
    if (previous) {
      previous.role = "admin";
      previous.updatedAt = now;
    }
    target.role = "owner";
    target.schoolId = null;
    target.disabled = false;
    target.passwordHash = hash;
    target.updatedAt = now;
    await saveStaffAccounts(list);
    return { target, previous };
  });
  if (!result) {
    console.error(`[owner-reset] ${username ? `아이디 ${username} 계정을` : "총괄 계정을"} 찾지 못해 적용하지 않았습니다.`);
    return;
  }
  staffSessions.revokeAccount(result.target.id);
  if (result.previous) staffSessions.renameAccount(result.previous.id, result.previous.displayName, "admin", null);
  await withDocLock("settings", () => saveNotificationSettings({ ...loadNotificationSettings(), ownerResetApplied: fingerprint }));
  audit(null, "owner.reset", result.target.username, result.previous ? `${result.previous.username} → ${result.target.username}` : "비밀번호 재설정");
  console.warn(`[owner-reset] 총괄 비상 복구를 적용했습니다 (${result.target.username}). 로그인해서 비밀번호를 바꾸고 OWNER_RESET_* 환경변수를 지워 주세요.`);
}

/** 낮 시간에 10분마다 자기 주소를 불러 무료 플랜 서버가 잠들지 않게 한다 (keepAwake.ts). */
function startKeepAwake() {
  const window = parseKeepAwakeHours(process.env.KEEP_AWAKE_HOURS);
  const url = keepAwakeUrl();
  if (!window || !url || process.env.NODE_ENV !== "production") return;
  console.log(`[keep-awake] 한국 시간 ${window.start}시~${window.end}시에는 10분마다 깨어 있게 합니다.`);
  setInterval(() => {
    if (!withinKeepAwake(window)) return;
    fetch(url, { signal: AbortSignal.timeout(10000) }).catch(() => undefined);
  }, 10 * 60 * 1000).unref?.();
}

async function startServer() {
  await initializeDataStore();
  await applyOwnerReset().catch((err) => console.error("[owner-reset] 적용 실패:", err instanceof Error ? err.message : err));
  // 사진 버킷 준비는 기동을 막지 않는다. 실패하면 첫 사진 업로드 때 다시 시도한다.
  void ensurePhotoBackend();
  const isProduction =
    process.env.NODE_ENV === "production" || process.argv[1]?.endsWith("server.cjs");

  const publicPath = path.join(process.cwd(), "public");
  if (fs.existsSync(publicPath)) {
    app.use(express.static(publicPath));
    // 안드로이드 앱(APK)이 이 사이트의 앱임을 확인하는 파일. express.static 은 점(.)으로 시작하는 폴더를 내보내지 않아 따로 연다.
    app.use("/.well-known", express.static(path.join(publicPath, ".well-known")));
  }

  if (!isProduction) {
    const vite = await createViteServer({ server: { middlewareMode: true }, appType: "spa" });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    // 화면 파일(assets/…)은 이름에 내용 해시가 붙어 있어 내용이 바뀌면 이름도 바뀐다.
    // 그래서 브라우저가 다시 묻지 않고 1년 동안 써도 된다. index.html 은 지금처럼 매번 새로 확인한다.
    app.use("/assets", express.static(path.join(distPath, "assets"), { immutable: true, maxAge: "1y", index: false }));
    app.use(express.static(distPath));
    // 재배포로 사라진 예전 화면 파일(assets/…)은 index.html 대신 404 로 답한다.
    // 열어 둔 탭은 이 실패를 보고 한 번 새로고침해 새 버전을 받는다 (src/utils/lazyScreen.ts).
    app.use("/assets", (_req, res) => {
      res.status(404).end();
    });
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);

    // 기동을 막지 않도록 응답을 기다리지 않고 백그라운드로 돌린다.
    backfillMissingRiskAnalysis().catch((err) => {
      console.error("[risk] 자동 채점 실패:", err instanceof Error ? err.message : err);
    });

    // 월간 보고: 깨어날 때 한 번, 이후 30분마다 아직 안 보냈는지 확인한다.
    const checkMonthly = () => maybeSendMonthlyReport().catch((err) => {
      console.error("[notify] 월간 보고 확인 실패:", err instanceof Error ? err.message : err);
    });
    setTimeout(checkMonthly, 15_000).unref?.();
    setInterval(checkMonthly, 30 * 60 * 1000).unref?.();

    // 자동 백업·오래된 삭제 사진 정리: 깨어날 때 한 번, 이후 30분마다 확인한다.
    setTimeout(() => void runMaintenance(), envNumber("MAINTENANCE_START_DELAY_MS", 30_000, 100)).unref?.();
    setInterval(() => void runMaintenance(), 30 * 60 * 1000).unref?.();

    // 저장하지 못한 운영 기록을 5분마다 다시 저장해 본다 (SQL 을 고친 뒤 새 기록을 기다리지 않아도 되게).
    setInterval(() => { if (pendingAudit.length) void flushAudit(); }, envNumber("AUDIT_RETRY_INTERVAL_MS", 5 * 60 * 1000, 200)).unref?.();

    // 다른 서버(배포 중 옛 서버)가 바꾼 문서를 30초마다 확인해 가져온다.
    if (useSupabaseStore) {
      setInterval(() => {
        syncFromStore().catch((err) => console.error("[store] 다른 서버 변경 확인 실패:", err instanceof Error ? err.message : err));
      }, envNumber("STORE_SYNC_INTERVAL_MS", 30_000, 200)).unref?.();
    }

    startKeepAwake();
  });
}

startServer();
