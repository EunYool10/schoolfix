/**
 * 운영진 현황 — 순수 로직 (화면·테스트가 같이 쓴다)
 *
 * 운영진 화면이 이미 받아 둔 신고 목록으로 계산한다(따로 서버에 묻지 않는다).
 * 공개 보류 신고는 처리 대상이 아니라서 숫자에서 빼고, "공개 전 검토" 건수로만 따로 센다.
 */

import { computeSla } from "./sla";
import { matchSpot, spotIndex, type FacilityMap, type PlaceReport } from "./facilityMap";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

export const DASHBOARD_PERIODS = [
  { days: 7, label: "최근 7일" },
  { days: 30, label: "최근 30일" },
  { days: 90, label: "최근 90일" },
  { days: 365, label: "최근 1년" },
] as const;

export interface DashboardReport extends PlaceReport {
  title?: string | null;
  category: string;
  status: string;
  moderationStatus?: string | null;
  riskLevel?: string | null;
  assignee?: string | null;
  createdAt: string;
  completedAt?: string | null;
  plannedDate?: string | null;
  history?: Array<{ at: string; action: string; actor: string; actorName?: string | null; from?: string | null; to?: string | null }>;
}

export interface DashboardTotals {
  /** 지금 처리할 신고 (공개됐고 완료 전) */
  open: number;
  /** 기간 안에 접수 */
  received: number;
  /** 기간 안에 접수한 신고 중 지금 처리 완료 */
  resolvedOfReceived: number;
  /** 해결률 (%) — 기간 안 접수가 없으면 null */
  resolutionRate: number | null;
  /** 기간 안에 처리 완료 (접수 시기와 무관) */
  completed: number;
  /** 기간 안에 완료한 신고의 평균 처리 시간 (시간) — 없으면 null */
  avgHours: number | null;
  /** 처리 안 된 신고 중 기한이 지난 것 */
  overdue: number;
  /** 처리 안 된 긴급 신고 */
  urgentOpen: number;
  /** 공개 전 검토 대기 */
  held: number;
  /** 위험도 분석이 아직 없는 처리할 신고 */
  unanalyzedOpen: number;
}

export interface BreakdownRow {
  label: string;
  total: number;
  open: number;
  overdue: number;
}

export interface AssigneeRow {
  /** 담당자 이름. 담당자가 없는 처리할 신고는 "미지정" */
  name: string;
  unassigned: boolean;
  open: number;
  overdue: number;
  urgentOpen: number;
  completed: number;
  avgHours: number | null;
}

export interface ActivityEntry {
  at: string;
  reportId: string;
  reportTitle: string;
  action: string;
  actor: string;
  actorName: string | null;
  from: string | null;
  to: string | null;
}

export interface WeekPoint {
  /** 그 주 월요일 (한국 날짜) */
  weekStart: string;
  label: string;
  received: number;
  completed: number;
}

export interface Dashboard<R> {
  periodDays: number;
  totals: DashboardTotals;
  /** 먼저 볼 신고 — 처리 안 된 것 중 기한 초과·긴급·높음 (최대 limit 건) */
  attention: R[];
  attentionTotal: number;
  byBuilding: BreakdownRow[];
  byPlace: BreakdownRow[];
  byCategory: BreakdownRow[];
  byAssignee: AssigneeRow[];
  activity: ActivityEntry[];
  weeks: WeekPoint[];
}

const RISK_ORDER: Record<string, number> = { 긴급: 0, 높음: 1, 중간: 2, 낮음: 3 };

function kstDate(ms: number): string {
  return new Date(ms + 9 * HOUR_MS).toISOString().slice(0, 10);
}

/** 한국 시간 기준 그 주 월요일 */
export function weekStartOf(ms: number): string {
  const date = new Date(Date.parse(`${kstDate(ms)}T00:00:00Z`));
  const day = (date.getUTCDay() + 6) % 7;
  return new Date(date.getTime() - day * DAY_MS).toISOString().slice(0, 10);
}

function addRow(rows: Map<string, BreakdownRow>, label: string, open: boolean, overdue: boolean) {
  const row = rows.get(label) ?? { label, total: 0, open: 0, overdue: 0 };
  row.total += 1;
  if (open) row.open += 1;
  if (overdue) row.overdue += 1;
  rows.set(label, row);
}

const sortRows = (rows: Map<string, BreakdownRow>) => [...rows.values()].sort((a, b) => b.open - a.open || b.total - a.total || a.label.localeCompare(b.label, "ko"));

export function buildDashboard<R extends DashboardReport>(all: R[], options: { now?: number; periodDays?: number; map?: FacilityMap<unknown> | null; attentionLimit?: number; activityLimit?: number; weeks?: number } = {}): Dashboard<R> {
  const now = options.now ?? Date.now();
  const periodDays = options.periodDays ?? 30;
  const since = now - periodDays * DAY_MS;
  const held = all.filter((r) => r.moderationStatus === "held").length;
  const reports = all.filter((r) => r.moderationStatus !== "held");
  const sla = new Map(reports.map((r) => [r.id, computeSla({ riskLevel: r.riskLevel, status: r.status, createdAt: r.createdAt, completedAt: r.completedAt }, now)]));
  const isOpen = (r: R) => r.status !== "completed";
  const isOverdue = (r: R) => isOpen(r) && Boolean(sla.get(r.id)?.overdue);
  const inPeriod = (iso: string | null | undefined) => Boolean(iso) && Date.parse(iso as string) >= since && Date.parse(iso as string) <= now;

  const open = reports.filter(isOpen);
  const received = reports.filter((r) => inPeriod(r.createdAt));
  const resolvedOfReceived = received.filter((r) => r.status === "completed").length;
  const completed = reports.filter((r) => r.status === "completed" && inPeriod(r.completedAt));
  const durations = completed.map((r) => (Date.parse(r.completedAt as string) - Date.parse(r.createdAt)) / HOUR_MS).filter((h) => Number.isFinite(h) && h >= 0);

  const totals: DashboardTotals = {
    open: open.length,
    received: received.length,
    resolvedOfReceived,
    resolutionRate: received.length ? Math.round((resolvedOfReceived / received.length) * 100) : null,
    completed: completed.length,
    avgHours: durations.length ? Math.round((durations.reduce((s, h) => s + h, 0) / durations.length) * 10) / 10 : null,
    overdue: open.filter(isOverdue).length,
    urgentOpen: open.filter((r) => r.riskLevel === "긴급").length,
    held,
    unanalyzedOpen: open.filter((r) => !r.riskLevel).length,
  };

  const attentionAll = open
    .filter((r) => isOverdue(r) || r.riskLevel === "긴급" || r.riskLevel === "높음")
    .sort((a, b) => Number(isOverdue(b)) - Number(isOverdue(a)) || (RISK_ORDER[a.riskLevel ?? ""] ?? 4) - (RISK_ORDER[b.riskLevel ?? ""] ?? 4) || (sla.get(a.id)?.dueAt ?? "").localeCompare(sla.get(b.id)?.dueAt ?? ""));

  // 건물·장소·종류 — 기간 안에 들어온 신고와 지금 처리할 신고를 함께 센다
  const scope = reports.filter((r) => isOpen(r) || inPeriod(r.createdAt));
  const index = spotIndex(options.map ?? null);
  const buildings = new Map<string, BreakdownRow>();
  const places = new Map<string, BreakdownRow>();
  const categories = new Map<string, BreakdownRow>();
  for (const r of scope) {
    const match = matchSpot(r, options.map ?? null, index);
    const building = match ? index.get(match.spotId)?.building.name : r.buildingName?.trim();
    addRow(buildings, building || "건물 모름", isOpen(r), isOverdue(r));
    addRow(places, r.locationType || r.location, isOpen(r), isOverdue(r));
    addRow(categories, r.category, isOpen(r), isOverdue(r));
  }

  // 담당자별 — 처리할 신고와 기간 안에 끝낸 신고
  const people = new Map<string, AssigneeRow & { hours: number[] }>();
  const person = (name: string | null | undefined) => {
    const key = name?.trim() || "";
    const row = people.get(key) ?? { name: key || "미지정", unassigned: !key, open: 0, overdue: 0, urgentOpen: 0, completed: 0, avgHours: null, hours: [] };
    people.set(key, row);
    return row;
  };
  for (const r of open) {
    const row = person(r.assignee);
    row.open += 1;
    if (isOverdue(r)) row.overdue += 1;
    if (r.riskLevel === "긴급") row.urgentOpen += 1;
  }
  for (const r of completed) {
    if (!r.assignee?.trim()) continue;
    const row = person(r.assignee);
    row.completed += 1;
    const h = (Date.parse(r.completedAt as string) - Date.parse(r.createdAt)) / HOUR_MS;
    if (Number.isFinite(h) && h >= 0) row.hours.push(h);
  }
  const byAssignee = [...people.values()]
    .map(({ hours, ...row }) => ({ ...row, avgHours: hours.length ? Math.round((hours.reduce((s, h) => s + h, 0) / hours.length) * 10) / 10 : null }))
    .sort((a, b) => Number(a.unassigned) - Number(b.unassigned) || b.open - a.open || b.completed - a.completed || a.name.localeCompare(b.name, "ko"));

  // 최근 활동 — 처리 이력 (신고자·시스템 기록 포함)
  const activity: ActivityEntry[] = [];
  for (const r of all) {
    for (const entry of r.history ?? []) {
      activity.push({ at: entry.at, reportId: r.id, reportTitle: r.title || `${r.locationType || r.location} ${r.category}`, action: entry.action, actor: entry.actor, actorName: entry.actorName ?? null, from: entry.from ?? null, to: entry.to ?? null });
    }
  }
  activity.sort((a, b) => b.at.localeCompare(a.at));

  // 주별 접수·완료
  const weekCount = options.weeks ?? 8;
  const thisWeek = weekStartOf(now);
  const weeks: WeekPoint[] = [];
  for (let i = weekCount - 1; i >= 0; i--) {
    const start = new Date(Date.parse(`${thisWeek}T00:00:00Z`) - i * 7 * DAY_MS).toISOString().slice(0, 10);
    weeks.push({ weekStart: start, label: `${Number(start.slice(5, 7))}/${Number(start.slice(8, 10))}`, received: 0, completed: 0 });
  }
  const weekIndex = new Map(weeks.map((w, i) => [w.weekStart, i]));
  for (const r of reports) {
    const a = weekIndex.get(weekStartOf(Date.parse(r.createdAt)));
    if (a !== undefined) weeks[a].received += 1;
    if (r.status === "completed" && r.completedAt) {
      const b = weekIndex.get(weekStartOf(Date.parse(r.completedAt)));
      if (b !== undefined) weeks[b].completed += 1;
    }
  }

  return {
    periodDays,
    totals,
    attention: attentionAll.slice(0, options.attentionLimit ?? 8),
    attentionTotal: attentionAll.length,
    byBuilding: sortRows(buildings),
    byPlace: sortRows(places),
    byCategory: sortRows(categories),
    byAssignee,
    activity: activity.slice(0, options.activityLimit ?? 12),
    weeks,
  };
}

/** "3.5시간" "2.1일" */
export function formatDuration(hours: number | null): string {
  if (hours === null) return "-";
  return hours < 48 ? `${Math.round(hours * 10) / 10}시간` : `${(hours / 24).toFixed(1)}일`;
}
