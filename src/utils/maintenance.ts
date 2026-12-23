/**
 * 수리 작업 — 순수 로직 (서버·화면·테스트가 같이 쓴다)
 *
 * 신고는 "어디가 고장 났다" 는 알림이고, 수리 작업은 "누가 언제 얼마를 들여 고쳤다" 는 기록이다.
 * 신고 여러 건을 수리 작업 하나로 묶을 수 있고(같은 배관 누수 신고 3건 → 배관 교체 1건),
 * 신고 없이 정기 점검에서 찾은 일도 수리 작업으로 만들 수 있다.
 *
 * 같은 곳의 지난 수리와, 수리를 마친 뒤 같은 곳에서 다시 들어온 신고(재고장)를 이어서 보여 준다.
 */

import { compactText, matchSpot, placeTextOf, spotIndex, type FacilityMap, type PlaceReport } from "./facilityMap";
import { isValidDate, kstToday } from "./plannedDate";

export const WORK_ORDER_STATUSES = ["requested", "scheduled", "in_progress", "done", "cancelled"] as const;
export type WorkOrderStatus = (typeof WORK_ORDER_STATUSES)[number];

export const WORK_ORDER_STATUS_LABEL: Record<WorkOrderStatus, string> = {
  requested: "요청",
  scheduled: "일정 잡힘",
  in_progress: "수리 중",
  done: "완료",
  cancelled: "취소",
};

export const WORK_ORDER_LIMITS = {
  title: 80,
  description: 1000,
  place: 120,
  person: 60,
  note: 300,
  reports: 20,
  photos: 4,
  history: 60,
  perSchool: 2000,
  /** 비용 상한 (원) — 잘못 친 숫자를 막는 정도 */
  maxCost: 10_000_000_000,
} as const;

/** 수리를 마친 뒤 이 기간 안에 같은 곳에서 들어온 신고를 "재고장" 으로 본다 */
export const REFAULT_DAYS = 90;

export interface WorkOrderHistory {
  at: string;
  by: string;
  action: "create" | "status" | "assignee" | "schedule" | "cost" | "photo" | "report" | "edit";
  from?: string | null;
  to?: string | null;
}

export interface WorkOrder<Photo> {
  id: string;
  schoolId: string;
  title: string;
  description: string;
  /** 문제 종류 (신고와 같은 목록). 정하지 않았으면 null */
  category: string | null;
  /** 장소 글 (예: "본관 · 2층 · 남자화장실") */
  place: string;
  /** 학교 지도의 위치 점 */
  mapSpotId: string | null;
  /** 이 수리로 고치는 신고들 */
  reportIds: string[];
  /** 맡은 사람 (교직원) */
  assignee: string | null;
  /** 수리 업체 */
  vendor: string | null;
  status: WorkOrderStatus;
  /** 수리 예정일 "YYYY-MM-DD" */
  scheduledDate: string | null;
  completedAt: string | null;
  /** 예상 수리비·실제 수리비 (원, 정수). 모르면 null */
  estimatedCost: number | null;
  actualCost: number | null;
  beforePhotos: Photo[];
  afterPhotos: Photo[];
  history: WorkOrderHistory[];
  createdAt: string;
  createdBy: string;
  updatedAt: string;
  version: number;
}

export const WORK_ORDER_VERSION = 1;

const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

function readCost(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(String(value).replace(/[,\s원]/g, ""));
  return Number.isFinite(n) && n >= 0 && n <= WORK_ORDER_LIMITS.maxCost ? Math.round(n) : null;
}

/**
 * 저장소에서 읽은 수리 작업을 지금 형식으로 맞춘다 (옛 형식·빠진 칸 정리). 멱등이다.
 * 알아볼 수 없는 항목(id·학교가 없는 것)만 버린다.
 */
export function normalizeWorkOrders<Photo>(raw: unknown, readPhoto: (value: unknown) => Photo | null): WorkOrder<Photo>[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const list: WorkOrder<Photo>[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const v = item as Record<string, unknown>;
    const id = typeof v.id === "string" ? v.id : "";
    const schoolId = typeof v.schoolId === "string" ? v.schoolId : "";
    if (!id || !schoolId || seen.has(id)) continue;
    seen.add(id);
    const status = (WORK_ORDER_STATUSES as readonly string[]).includes(v.status as string) ? (v.status as WorkOrderStatus) : "requested";
    const photos = (value: unknown) => (Array.isArray(value) ? value : []).map(readPhoto).filter((p): p is Photo => p !== null).slice(0, WORK_ORDER_LIMITS.photos);
    const createdAt = typeof v.createdAt === "string" ? v.createdAt : new Date(0).toISOString();
    list.push({
      id,
      schoolId,
      title: text(v.title, WORK_ORDER_LIMITS.title) || "수리 작업",
      description: text(v.description, WORK_ORDER_LIMITS.description),
      category: text(v.category, 20) || null,
      place: text(v.place, WORK_ORDER_LIMITS.place),
      mapSpotId: text(v.mapSpotId, 40) || null,
      reportIds: [...new Set((Array.isArray(v.reportIds) ? v.reportIds : []).filter((r): r is string => typeof r === "string"))].slice(0, WORK_ORDER_LIMITS.reports),
      assignee: text(v.assignee, WORK_ORDER_LIMITS.person) || null,
      vendor: text(v.vendor, WORK_ORDER_LIMITS.person) || null,
      status,
      scheduledDate: isValidDate(v.scheduledDate) ? (v.scheduledDate as string) : null,
      completedAt: status === "done" && typeof v.completedAt === "string" ? v.completedAt : null,
      estimatedCost: readCost(v.estimatedCost),
      actualCost: readCost(v.actualCost),
      beforePhotos: photos(v.beforePhotos),
      afterPhotos: photos(v.afterPhotos),
      history: (Array.isArray(v.history) ? v.history : []).filter((h): h is WorkOrderHistory => Boolean(h) && typeof (h as WorkOrderHistory).at === "string").slice(-WORK_ORDER_LIMITS.history),
      createdAt,
      createdBy: text(v.createdBy, WORK_ORDER_LIMITS.person) || "알 수 없음",
      updatedAt: typeof v.updatedAt === "string" ? v.updatedAt : createdAt,
      version: WORK_ORDER_VERSION,
    });
  }
  return list;
}

// ---------------------------------------------------------------------------
// 입력 검사
// ---------------------------------------------------------------------------

export interface WorkOrderInput {
  title?: string;
  description?: string;
  category?: string | null;
  place?: string;
  mapSpotId?: string | null;
  reportIds?: string[];
  assignee?: string | null;
  vendor?: string | null;
  status?: WorkOrderStatus;
  scheduledDate?: string | null;
  estimatedCost?: number | null;
  actualCost?: number | null;
}

export interface WorkOrderContext {
  categories: readonly string[];
  spotIds: Set<string>;
  /** 이 학교의 신고 id (지워지지 않은 것) */
  reportIds: Set<string>;
  today?: string;
}

/**
 * 만들기(partial=false)·고치기(partial=true) 입력 검사. 보내지 않은 칸은 결과에 넣지 않는다.
 * 비용은 "120,000" 처럼 쉼표·원이 붙어도 받는다.
 */
export function readWorkOrderInput(body: unknown, ctx: WorkOrderContext, partial: boolean): { ok: true; input: WorkOrderInput } | { ok: false; error: string } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const input: WorkOrderInput = {};
  const has = (key: string) => Object.prototype.hasOwnProperty.call(b, key) && b[key] !== undefined;
  if (!partial || has("title")) {
    const title = text(b.title, WORK_ORDER_LIMITS.title + 1);
    if (title.length < 2 || title.length > WORK_ORDER_LIMITS.title) return { ok: false, error: `수리 작업 이름을 2~${WORK_ORDER_LIMITS.title}자로 적어주세요.` };
    input.title = title;
  }
  if (has("description")) {
    const description = text(b.description, WORK_ORDER_LIMITS.description + 1);
    if (description.length > WORK_ORDER_LIMITS.description) return { ok: false, error: `작업 내용은 ${WORK_ORDER_LIMITS.description}자까지 적을 수 있습니다.` };
    input.description = description;
  }
  if (has("category")) {
    const category = text(b.category, 20) || null;
    if (category && !ctx.categories.includes(category)) return { ok: false, error: "문제 종류를 목록에서 골라주세요." };
    input.category = category;
  }
  if (has("place")) {
    const place = text(b.place, WORK_ORDER_LIMITS.place + 1);
    if (place.length > WORK_ORDER_LIMITS.place) return { ok: false, error: `장소는 ${WORK_ORDER_LIMITS.place}자까지 적을 수 있습니다.` };
    input.place = place;
  }
  if (has("mapSpotId")) {
    const spot = text(b.mapSpotId, 40) || null;
    if (spot && !ctx.spotIds.has(spot)) return { ok: false, error: "학교 지도에 없는 위치입니다. 지도를 새로 불러온 뒤 다시 골라주세요." };
    input.mapSpotId = spot;
  }
  if (has("reportIds")) {
    if (!Array.isArray(b.reportIds) || b.reportIds.some((id) => typeof id !== "string")) return { ok: false, error: "연결할 신고 형식이 올바르지 않습니다." };
    const ids = [...new Set(b.reportIds as string[])];
    if (ids.length > WORK_ORDER_LIMITS.reports) return { ok: false, error: `신고는 ${WORK_ORDER_LIMITS.reports}건까지 연결할 수 있습니다.` };
    const missing = ids.filter((id) => !ctx.reportIds.has(id));
    if (missing.length) return { ok: false, error: `이 학교에 없는 신고입니다: ${missing.slice(0, 3).join(", ")}` };
    input.reportIds = ids;
  }
  for (const key of ["assignee", "vendor"] as const) {
    if (!has(key)) continue;
    const value = text(b[key], WORK_ORDER_LIMITS.person + 1);
    if (value.length > WORK_ORDER_LIMITS.person) return { ok: false, error: `${key === "assignee" ? "담당자" : "업체"}는 ${WORK_ORDER_LIMITS.person}자까지 적을 수 있습니다.` };
    input[key] = value || null;
  }
  if (has("status")) {
    if (!(WORK_ORDER_STATUSES as readonly string[]).includes(b.status as string)) return { ok: false, error: "수리 상태가 올바르지 않습니다." };
    input.status = b.status as WorkOrderStatus;
  }
  if (has("scheduledDate")) {
    const date = text(b.scheduledDate, 10) || null;
    if (date && !isValidDate(date)) return { ok: false, error: "수리 예정일 형식이 올바르지 않습니다." };
    input.scheduledDate = date;
  }
  for (const key of ["estimatedCost", "actualCost"] as const) {
    if (!has(key)) continue;
    const raw = b[key];
    if (raw === null || raw === "") { input[key] = null; continue; }
    const cost = readCost(raw);
    if (cost === null) return { ok: false, error: `${key === "estimatedCost" ? "예상" : "실제"} 수리비는 0원부터 100억 원 사이 숫자로 적어주세요.` };
    input[key] = cost;
  }
  return { ok: true, input };
}

/** "WO-20261223-01" — 한국 날짜 + 그날 일련번호 */
export function nextWorkOrderId(existing: Array<{ id: string }>, now = Date.now()): string {
  const prefix = `WO-${kstToday(now).replace(/-/g, "")}-`;
  const last = existing.reduce((max, item) => {
    if (!item.id.startsWith(prefix)) return max;
    const n = Number.parseInt(item.id.slice(prefix.length), 10);
    return Number.isFinite(n) && n > max ? n : max;
  }, 0);
  return `${prefix}${String(last + 1).padStart(2, "0")}`;
}

/** 바뀐 값을 적용하고 이력을 남긴다. 무엇이 바뀌었는지 돌려준다 */
export function applyWorkOrderInput<Photo>(order: WorkOrder<Photo>, input: WorkOrderInput, by: string, now: string): string[] {
  const changed: string[] = [];
  const log = (action: WorkOrderHistory["action"], from: string | null, to: string | null) => {
    order.history = [...order.history, { at: now, by, action, from, to }].slice(-WORK_ORDER_LIMITS.history);
  };
  if (input.status !== undefined && input.status !== order.status) {
    log("status", WORK_ORDER_STATUS_LABEL[order.status], WORK_ORDER_STATUS_LABEL[input.status]);
    order.status = input.status;
    order.completedAt = input.status === "done" ? now : null;
    changed.push("status");
  }
  if (input.assignee !== undefined && input.assignee !== order.assignee) {
    log("assignee", order.assignee, input.assignee);
    order.assignee = input.assignee;
    changed.push("assignee");
  }
  if (input.vendor !== undefined && input.vendor !== order.vendor) {
    log("assignee", order.vendor ? `업체 ${order.vendor}` : null, input.vendor ? `업체 ${input.vendor}` : null);
    order.vendor = input.vendor;
    changed.push("vendor");
  }
  if (input.scheduledDate !== undefined && input.scheduledDate !== order.scheduledDate) {
    log("schedule", order.scheduledDate, input.scheduledDate);
    order.scheduledDate = input.scheduledDate;
    changed.push("scheduledDate");
  }
  for (const key of ["estimatedCost", "actualCost"] as const) {
    if (input[key] === undefined || input[key] === order[key]) continue;
    log("cost", `${key === "estimatedCost" ? "예상" : "실제"} ${formatWon(order[key])}`, `${key === "estimatedCost" ? "예상" : "실제"} ${formatWon(input[key] ?? null)}`);
    order[key] = input[key] ?? null;
    changed.push(key);
  }
  if (input.reportIds !== undefined && input.reportIds.join() !== order.reportIds.join()) {
    const added = input.reportIds.filter((id) => !order.reportIds.includes(id));
    const removed = order.reportIds.filter((id) => !input.reportIds?.includes(id));
    log("report", removed.length ? `뺌 ${removed.join(", ")}` : null, added.length ? `이음 ${added.join(", ")}` : null);
    order.reportIds = input.reportIds;
    changed.push("reportIds");
  }
  const edits = (["title", "description", "category", "place", "mapSpotId"] as const).filter((key) => input[key] !== undefined && input[key] !== order[key]);
  if (edits.length) {
    for (const key of edits) (order as unknown as Record<string, unknown>)[key] = input[key] ?? (key === "title" || key === "description" || key === "place" ? "" : null);
    log("edit", null, edits.map((key) => ({ title: "이름", description: "내용", category: "종류", place: "장소", mapSpotId: "지도 위치" })[key]).join("·") + " 고침");
    changed.push(...edits);
  }
  if (changed.length) order.updatedAt = now;
  return changed;
}

// ---------------------------------------------------------------------------
// 비용 · 이력
// ---------------------------------------------------------------------------

export function formatWon(value: number | null): string {
  return value === null ? "미정" : `${value.toLocaleString("ko-KR")}원`;
}

export interface CostSummary {
  /** 취소를 뺀 작업 수 */
  count: number;
  estimatedTotal: number;
  /** 예상 비용을 적은 작업 수 */
  estimatedCount: number;
  actualTotal: number;
  actualCount: number;
  /** 예상·실제를 둘 다 적은 완료 작업의 (실제 − 예상) 합 */
  difference: number | null;
  comparedCount: number;
}

export function costSummary(orders: Array<Pick<WorkOrder<unknown>, "status" | "estimatedCost" | "actualCost">>): CostSummary {
  const live = orders.filter((order) => order.status !== "cancelled");
  const estimated = live.filter((order) => order.estimatedCost !== null);
  const actual = live.filter((order) => order.actualCost !== null);
  const compared = live.filter((order) => order.status === "done" && order.estimatedCost !== null && order.actualCost !== null);
  return {
    count: live.length,
    estimatedTotal: estimated.reduce((sum, order) => sum + (order.estimatedCost ?? 0), 0),
    estimatedCount: estimated.length,
    actualTotal: actual.reduce((sum, order) => sum + (order.actualCost ?? 0), 0),
    actualCount: actual.length,
    difference: compared.length ? compared.reduce((sum, order) => sum + ((order.actualCost ?? 0) - (order.estimatedCost ?? 0)), 0) : null,
    comparedCount: compared.length,
  };
}

/** 같은 곳인지 비교할 열쇠 — 지도 위치가 있으면 그 점, 없으면 장소 글 */
export function orderPlaceKey(order: Pick<WorkOrder<unknown>, "mapSpotId" | "place">): string | null {
  if (order.mapSpotId) return `spot:${order.mapSpotId}`;
  const place = compactText(order.place);
  return place.length >= 2 ? `place:${place}` : null;
}

export interface RepairReport extends PlaceReport {
  title?: string | null;
  category: string;
  status: string;
  moderationStatus?: string | null;
  createdAt: string;
}

export interface RepairTimeline<R> {
  /** 같은 곳에서 이 작업보다 먼저 끝낸 수리 (최근 것부터) */
  previous: Array<WorkOrder<unknown>>;
  /** 이 수리를 마친 뒤 REFAULT_DAYS 안에 같은 곳에서 들어온 신고 — 재고장 */
  refaults: R[];
}

/**
 * 수리 이력과 재고장 이력.
 * 같은 곳 = 지도 위치 점이 같거나(신고는 직접 지정·자동 연결 모두), 지도 위치가 없으면 장소 글이 같은 것.
 * 이 작업에 이어진 신고는 재고장에서 뺀다.
 */
export function repairTimeline<Photo, R extends RepairReport>(order: WorkOrder<Photo>, orders: Array<WorkOrder<Photo>>, reports: R[], map: FacilityMap<unknown> | null): RepairTimeline<R> {
  const key = orderPlaceKey(order);
  const linked = new Set(order.reportIds);
  const index = spotIndex(map);
  const reportKeys = (report: R): string[] => {
    const keys: string[] = [];
    const match = matchSpot(report, map, index);
    if (match) keys.push(`spot:${match.spotId}`);
    const place = compactText(placeTextOf(report));
    if (place.length >= 2) keys.push(`place:${place}`);
    return keys;
  };
  // 이 작업과 같은 곳으로 보는 열쇠: 작업 자체 + 이어진 신고들의 장소
  const keys = new Set<string>(key ? [key] : []);
  for (const report of reports) if (linked.has(report.id)) for (const k of reportKeys(report)) keys.add(k);
  if (keys.size === 0) return { previous: [], refaults: [] };
  const previous = orders
    .filter((other) => other.id !== order.id && other.schoolId === order.schoolId && other.status === "done" && other.completedAt && other.completedAt < (order.completedAt ?? order.createdAt))
    .filter((other) => {
      const otherKey = orderPlaceKey(other);
      if (otherKey && keys.has(otherKey)) return true;
      return reports.some((report) => other.reportIds.includes(report.id) && reportKeys(report).some((k) => keys.has(k)));
    })
    .sort((a, b) => (b.completedAt ?? "").localeCompare(a.completedAt ?? ""));
  let refaults: R[] = [];
  if (order.status === "done" && order.completedAt) {
    const done = Date.parse(order.completedAt);
    const until = done + REFAULT_DAYS * 24 * 60 * 60 * 1000;
    refaults = reports
      .filter((report) => !linked.has(report.id) && report.moderationStatus !== "held")
      .filter((report) => {
        const at = Date.parse(report.createdAt);
        return at > done && at <= until && (!order.category || report.category === order.category) && reportKeys(report).some((k) => keys.has(k));
      })
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  return { previous: previous as Array<WorkOrder<unknown>>, refaults };
}
