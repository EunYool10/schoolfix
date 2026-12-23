/**
 * 시설 분석 — 순수 로직 (화면·테스트가 같이 쓴다)
 *
 * 지난 1년 신고 기록으로
 *  - 자주 고장 나는 곳(같은 곳으로 묶은 신고)과 다시 고장 난 횟수
 *  - 장소 유형 × 문제 종류마다 다시 고장 나는 비율
 *  - 정기 점검이 없는 곳 중 점검이 필요해 보이는 곳
 *  - 다음 고장 예상 시기
 * 를 계산한다. 외부 AI 를 부르지 않는 규칙 계산이라 같은 기록이면 결과가 늘 같다.
 *
 * "실제 기록" (있었던 일)과 "예측" (기록으로 계산한 추정)을 결과에서 나눠 담고,
 * 예측에는 근거(간격들)와 신뢰 수준을 붙인다. 기록이 모자라면 예측하지 않는다.
 */

import { compactText, matchSpot, placeTextOf, spotIndex, spotLabel, type FacilityMap, type PlaceReport } from "./facilityMap";
import { candidatePlaceText, placeTokens } from "./similarReports";
import { INSPECTION_CYCLES } from "./inspections";
import { daysBetween, kstToday } from "./plannedDate";
import { RECURRENCE_DAYS } from "./recurrence";

const DAY_MS = 24 * 60 * 60 * 1000;
export const ANALYSIS_WINDOW_DAYS = 365;
/** 며칠 안에 같은 곳·같은 종류로 다시 들어온 신고는 같은 고장 한 번으로 본다 (여러 학생이 같은 고장을 신고) */
export const SAME_EVENT_DAYS = 3;
/** 예측에 필요한 최소 고장 횟수 */
export const MIN_EVENTS_FOR_PREDICTION = 3;
/** 분석 결과를 믿을 만하다고 보는 최소 신고 수 */
export const MIN_REPORTS_FOR_ANALYSIS = 10;

export type Confidence = "높음" | "보통" | "낮음";

export interface InsightReport extends PlaceReport {
  title?: string | null;
  description?: string | null;
  category: string;
  status: string;
  moderationStatus?: string | null;
  riskLevel?: string | null;
  createdAt: string;
  completedAt?: string | null;
}

export interface InsightInspection {
  id: string;
  name: string;
  locationType: string | null;
  place: string | null;
}

export interface InsightWorkOrder {
  id: string;
  reportIds: string[];
  status: string;
  actualCost: number | null;
}

export interface Prediction {
  category: string;
  /** 다음 고장 예상일 "YYYY-MM-DD" (한국 날짜) */
  nextDate: string;
  /** 고장 사이 간격의 가운데값(일) */
  intervalDays: number;
  /** 예측에 쓴 고장 횟수 */
  events: number;
  intervals: number[];
  confidence: Confidence;
  /** 화면에 그대로 보여 주는 근거 */
  basis: string;
  /** 예상일이 이미 지났는지 */
  overdue: boolean;
}

export interface PlaceInsight {
  key: string;
  label: string;
  spotId: string | null;
  locationType: string;
  /** 최근 것부터 */
  reportIds: string[];
  total: number;
  open: number;
  categories: Array<[string, number]>;
  firstAt: string;
  lastAt: string;
  /** 고친 지 RECURRENCE_DAYS 일 안에 같은 곳·같은 종류로 다시 들어온 신고 수 */
  recurrences: number;
  repairs: number;
  repairCost: number | null;
  /** 이 곳을 보는 정기 점검 항목 이름 (없으면 null) */
  inspection: string | null;
  /** 실제 기록 (있었던 일만) */
  facts: string[];
  prediction: Prediction | null;
}

export interface PatternInsight {
  locationType: string;
  category: string;
  reports: number;
  completed: number;
  recurrences: number;
  /** 처리 완료한 신고 중 다시 고장 난 비율 (%). 완료가 3건 미만이면 null */
  recurrenceRate: number | null;
  /** 고친 뒤 다시 신고되기까지 걸린 날의 가운데값 */
  medianDaysToRecur: number | null;
  confidence: Confidence;
}

export interface InspectionSuggestion {
  key: string;
  name: string;
  locationType: string;
  place: string;
  cycleDays: number;
  reason: string;
  confidence: Confidence;
}

export interface FacilityAnalysis {
  windowDays: number;
  /** 분석에 쓴 신고 수 (공개 보류 제외, 지난 1년) */
  analyzed: number;
  /** 신고가 MIN_REPORTS_FOR_ANALYSIS 건 이상인지 */
  enough: boolean;
  places: PlaceInsight[];
  patterns: PatternInsight[];
  suggestions: InspectionSuggestion[];
}

export interface AnalysisOptions {
  map?: FacilityMap<unknown> | null;
  inspections?: InsightInspection[];
  workOrders?: InsightWorkOrder[];
  /** 방이 여러 개인 세부 장소 id (보통교실처럼). 세부 위치를 안 적은 신고끼리는 같은 곳으로 보지 않는다 */
  multiRoomLocationIds?: Set<string>;
  now?: number;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function coefficientOfVariation(values: number[]): number {
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  if (mean === 0) return Infinity;
  const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance) / mean;
}

function detailTokens(report: InsightReport): Set<string> {
  const tokens = placeTokens(candidatePlaceText({ ...report, id: report.id, status: report.status, location: report.location, category: report.category, createdAt: report.createdAt }));
  tokens.delete((report.locationType || report.location).toLowerCase());
  return tokens;
}

/** 지도 위치가 없는 두 신고가 같은 곳인지 — 다시 고장 난 곳(recurrence.ts)과 같은 기준에, 방이 여럿인 세부 장소는 뺀다 */
function samePlaceLoose(a: InsightReport, b: InsightReport, ta: Set<string>, tb: Set<string>, multiRoom: Set<string>): boolean {
  if ((a.locationType || a.location) !== (b.locationType || b.location)) return false;
  if (ta.size === 0 && tb.size === 0) return Boolean(a.locationId) && a.locationId === b.locationId && !multiRoom.has(a.locationId as string);
  if (ta.size === 0 || tb.size === 0) return false;
  let shared = 0;
  for (const token of ta) if (tb.has(token)) shared += 1;
  return shared >= 2 || (shared > 0 && shared === Math.min(ta.size, tb.size));
}

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** 고장 한 번 = 며칠 안에 몰려 들어온 신고 묶음. 묶음마다 첫 신고 시각 */
function failureEvents(reports: InsightReport[]): string[] {
  const sorted = [...reports].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const events: string[] = [];
  let last = -Infinity;
  for (const report of sorted) {
    const at = Date.parse(report.createdAt);
    if (at - last > SAME_EVENT_DAYS * DAY_MS) events.push(report.createdAt);
    last = at;
  }
  return events;
}

export function predictNext(reports: InsightReport[], category: string, today: string): Prediction | null {
  const events = failureEvents(reports.filter((r) => r.category === category));
  if (events.length < MIN_EVENTS_FOR_PREDICTION) return null;
  const days = events.map((at) => kstToday(Date.parse(at)));
  const intervals = days.slice(1).map((day, i) => daysBetween(days[i], day)).filter((d) => d > 0);
  if (intervals.length < MIN_EVENTS_FOR_PREDICTION - 1) return null;
  const mid = Math.round(median(intervals));
  if (mid < SAME_EVENT_DAYS) return null;
  const cv = coefficientOfVariation(intervals);
  const n = events.length;
  const confidence: Confidence = n >= 5 && cv <= 0.5 ? "높음" : (n >= 4 && cv <= 0.8) || cv <= 0.35 ? "보통" : "낮음";
  const nextDate = addDays(days[days.length - 1], mid);
  const shown = intervals.slice(-5);
  return {
    category,
    nextDate,
    intervalDays: mid,
    events: n,
    intervals,
    confidence,
    basis: `${category} 고장 ${n}번의 간격 ${shown.join("·")}일${intervals.length > shown.length ? " 등" : ""} → 가운데값 ${mid}일`,
    overdue: daysBetween(nextDate, today) > 0,
  };
}

function suggestedCycle(prediction: Prediction | null, recurrences: number): number {
  if (prediction) {
    const target = Math.max(7, prediction.intervalDays / 2);
    const fitting = INSPECTION_CYCLES.filter((cycle) => cycle.days <= target);
    return (fitting[fitting.length - 1] ?? INSPECTION_CYCLES[0]).days;
  }
  return recurrences > 0 ? 30 : 90;
}

function inspectionFor(label: string, locationType: string, tokens: Set<string>, inspections: InsightInspection[]): InsightInspection | null {
  const compactLabel = compactText(label);
  for (const item of inspections) {
    if (item.locationType && item.locationType !== locationType) continue;
    const place = compactText(item.place);
    if (place.length >= 2 && (compactLabel.includes(place) || place.includes(compactLabel))) return item;
    const itemTokens = placeTokens(`${item.place ?? ""} ${item.name}`);
    let shared = 0;
    for (const token of itemTokens) if (tokens.has(token)) shared += 1;
    if (shared >= 1 && item.locationType === locationType) return item;
  }
  return null;
}

/**
 * 시설 분석. 공개 보류 신고는 빼고, 지난 1년 신고만 쓴다.
 */
export function analyzeFacilities(all: InsightReport[], options: AnalysisOptions = {}): FacilityAnalysis {
  const now = options.now ?? Date.now();
  const today = kstToday(now);
  const since = now - ANALYSIS_WINDOW_DAYS * DAY_MS;
  const multiRoom = options.multiRoomLocationIds ?? new Set<string>();
  const reports = all.filter((r) => r.moderationStatus !== "held" && Date.parse(r.createdAt) >= since);
  const map = options.map ?? null;
  const index = spotIndex(map);

  // 1) 같은 곳끼리 묶기 — 지도 위치가 있으면 그 점, 없으면 장소 글 비교 (union-find)
  const parent = reports.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const union = (a: number, b: number) => { const ra = find(a); const rb = find(b); if (ra !== rb) parent[rb] = ra; };
  const spotOf = reports.map((r) => matchSpot(r, map, index)?.spotId ?? null);
  const tokens = reports.map(detailTokens);
  const bySpot = new Map<string, number>();
  for (let i = 0; i < reports.length; i++) {
    const spot = spotOf[i];
    if (!spot) continue;
    if (bySpot.has(spot)) union(bySpot.get(spot) as number, i);
    else bySpot.set(spot, i);
  }
  for (let i = 0; i < reports.length; i++) {
    if (spotOf[i]) continue;
    for (let j = i + 1; j < reports.length; j++) {
      if (spotOf[j]) continue;
      if (samePlaceLoose(reports[i], reports[j], tokens[i], tokens[j], multiRoom)) union(i, j);
    }
  }
  const clusters = new Map<number, number[]>();
  for (let i = 0; i < reports.length; i++) {
    const root = find(i);
    const members = clusters.get(root);
    if (members) members.push(i); else clusters.set(root, [i]);
  }

  // 2) 다시 고장 — 같은 묶음 안에서, 처리 완료 뒤 RECURRENCE_DAYS 일 안에 같은 종류로 다시 들어온 신고
  const recurDays = new Map<number, number>();
  for (const members of clusters.values()) {
    for (const i of members) {
      const r = reports[i];
      const created = Date.parse(r.createdAt);
      let best: number | null = null;
      for (const j of members) {
        const c = reports[j];
        if (j === i || c.status !== "completed" || !c.completedAt || c.category !== r.category) continue;
        const done = Date.parse(c.completedAt);
        if (Date.parse(c.createdAt) >= created || done > created || created - done > RECURRENCE_DAYS * DAY_MS) continue;
        const gap = Math.floor((created - done) / DAY_MS);
        if (best === null || gap < best) best = gap;
      }
      if (best !== null) recurDays.set(i, best);
    }
  }

  const orders = options.workOrders ?? [];
  const inspections = options.inspections ?? [];

  // 3) 장소마다
  const places: PlaceInsight[] = [];
  for (const [root, members] of clusters) {
    if (members.length < 2) continue;
    const list = members.map((i) => reports[i]).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const spotId = spotOf[members.find((i) => spotOf[i]) ?? -1] ?? null;
    const locationType = list[0].locationType || list[0].location;
    const texts = new Map<string, number>();
    for (const r of list) { const t = placeTextOf(r); texts.set(t, (texts.get(t) ?? 0) + 1); }
    const label = spotId ? spotLabel(index.get(spotId)) : [...texts.entries()].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)[0][0];
    const categories = [...list.reduce((m, r) => m.set(r.category, (m.get(r.category) ?? 0) + 1), new Map<string, number>()).entries()].sort((a, b) => b[1] - a[1]);
    const recurrences = members.filter((i) => recurDays.has(i)).length;
    const ids = new Set(list.map((r) => r.id));
    const related = orders.filter((order) => order.status !== "cancelled" && order.reportIds.some((id) => ids.has(id)));
    const costs = related.filter((order) => order.actualCost !== null);
    const allTokens = new Set<string>(members.flatMap((i) => [...tokens[i]]));
    const inspection = inspectionFor(label, locationType, allTokens, inspections);
    const open = list.filter((r) => r.status !== "completed").length;
    const prediction = predictNext(list, categories[0][0], today);
    const facts = [
      `지난 1년 신고 ${list.length}건${open ? ` (처리 중 ${open}건)` : ""} · ${categories.map(([c, n]) => `${c} ${n}`).join(", ")}`,
      recurrences ? `고친 지 ${RECURRENCE_DAYS}일 안에 다시 신고 ${recurrences}번` : null,
      related.length ? `수리 작업 ${related.length}건${costs.length ? ` · 실제 수리비 ${costs.reduce((s, o) => s + (o.actualCost ?? 0), 0).toLocaleString("ko-KR")}원` : ""}` : null,
      inspection ? `정기 점검 "${inspection.name}"에서 보는 곳` : null,
    ].filter((line): line is string => Boolean(line));
    places.push({
      key: spotId ? `spot:${spotId}` : `group:${reports[root].id}`,
      label,
      spotId,
      locationType,
      reportIds: list.map((r) => r.id),
      total: list.length,
      open,
      categories,
      firstAt: list[list.length - 1].createdAt,
      lastAt: list[0].createdAt,
      recurrences,
      repairs: related.length,
      repairCost: costs.length ? costs.reduce((s, o) => s + (o.actualCost ?? 0), 0) : null,
      inspection: inspection?.name ?? null,
      facts,
      prediction,
    });
  }
  places.sort((a, b) => b.recurrences * 2 + b.total - (a.recurrences * 2 + a.total) || b.lastAt.localeCompare(a.lastAt));

  // 4) 장소 유형 × 문제 종류
  const groups = new Map<string, number[]>();
  reports.forEach((r, i) => {
    const key = `${r.locationType || r.location}\u0000${r.category}`;
    const members = groups.get(key);
    if (members) members.push(i); else groups.set(key, [i]);
  });
  const patterns: PatternInsight[] = [];
  for (const [key, members] of groups) {
    if (members.length < 3) continue;
    const [locationType, category] = key.split("\u0000");
    const completed = members.filter((i) => reports[i].status === "completed").length;
    const recurring = members.filter((i) => recurDays.has(i));
    patterns.push({
      locationType,
      category,
      reports: members.length,
      completed,
      recurrences: recurring.length,
      recurrenceRate: completed >= 3 ? Math.round((recurring.length / completed) * 100) : null,
      medianDaysToRecur: recurring.length ? Math.round(median(recurring.map((i) => recurDays.get(i) as number))) : null,
      confidence: completed >= 10 ? "높음" : completed >= 5 ? "보통" : "낮음",
    });
  }
  patterns.sort((a, b) => (b.recurrenceRate ?? -1) - (a.recurrenceRate ?? -1) || b.reports - a.reports);

  // 5) 점검 추천 — 정기 점검이 없고, 다시 고장 났거나 90일 안에 3건 넘게 들어온 곳
  const recentSince = now - 90 * DAY_MS;
  const createdById = new Map(reports.map((r) => [r.id, Date.parse(r.createdAt)]));
  const suggestions: InspectionSuggestion[] = [];
  for (const place of places) {
    if (place.inspection) continue;
    const recent = place.reportIds.filter((id) => (createdById.get(id) ?? 0) >= recentSince).length;
    if (place.recurrences === 0 && recent < 3) continue;
    const cycleDays = suggestedCycle(place.prediction, place.recurrences);
    const why = [
      place.recurrences ? `다시 고장 ${place.recurrences}번` : null,
      recent >= 3 ? `최근 90일 신고 ${recent}건` : null,
      place.prediction ? `고장 간격 가운데값 ${place.prediction.intervalDays}일` : null,
    ].filter(Boolean).join(" · ");
    const confidence: Confidence = place.prediction?.confidence ?? (place.recurrences >= 2 || recent >= 5 ? "보통" : "낮음");
    suggestions.push({
      key: place.key,
      name: `${place.label.split(" · ").slice(-1)[0]} ${place.categories[0][0] === "기타" ? "점검" : `${place.categories[0][0]} 점검`}`.slice(0, 60),
      locationType: place.locationType,
      place: place.label.slice(0, 100),
      cycleDays,
      reason: why,
      confidence,
    });
  }

  return { windowDays: ANALYSIS_WINDOW_DAYS, analyzed: reports.length, enough: reports.length >= MIN_REPORTS_FOR_ANALYSIS, places, patterns, suggestions };
}

// ---------------------------------------------------------------------------
// 신고 하나를 지난 신고와 비교
// ---------------------------------------------------------------------------

function bigrams(value: string): Set<string> {
  const plain = value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const set = new Set<string>();
  for (let i = 0; i < plain.length - 1; i++) set.add(plain.slice(i, i + 2));
  return set;
}

function overlap(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let common = 0;
  for (const gram of a) if (b.has(gram)) common += 1;
  return common / Math.min(a.size, b.size);
}

export interface PastMatch<R> {
  report: R;
  /** 0~100 */
  score: number;
  reasons: string[];
}

/**
 * 이 신고와 비슷한 지난 신고 (처리 완료 포함). 점수 = 같은 곳 40 + 같은 종류 20 + 글이 겹치는 정도 40.
 * 55점 이상만, 높은 순으로 limit 건. 화면에 점수와 이유를 그대로 보여 준다.
 */
export function comparePastReports<R extends InsightReport>(target: R, all: R[], options: { map?: FacilityMap<unknown> | null; multiRoomLocationIds?: Set<string>; limit?: number } = {}): Array<PastMatch<R>> {
  const map = options.map ?? null;
  const index = spotIndex(map);
  const multiRoom = options.multiRoomLocationIds ?? new Set<string>();
  const targetSpot = matchSpot(target, map, index)?.spotId ?? null;
  const targetTokens = detailTokens(target);
  const targetText = bigrams([target.title, target.description].filter(Boolean).join(" "));
  const results: Array<PastMatch<R>> = [];
  for (const other of all) {
    if (other.id === target.id || other.moderationStatus === "held") continue;
    const otherSpot = matchSpot(other, map, index)?.spotId ?? null;
    const samePlace = targetSpot && otherSpot ? targetSpot === otherSpot : samePlaceLoose(target, other, targetTokens, detailTokens(other), multiRoom);
    const sameCategory = other.category === target.category;
    const textScore = overlap(targetText, bigrams([other.title, other.description].filter(Boolean).join(" ")));
    const score = Math.round((samePlace ? 40 : 0) + (sameCategory ? 20 : 0) + textScore * 40);
    if (score < 55) continue;
    results.push({
      report: other,
      score,
      reasons: [samePlace ? "같은 곳" : null, sameCategory ? "같은 종류" : null, textScore >= 0.3 ? `글 ${Math.round(textScore * 100)}% 겹침` : null].filter((r): r is string => Boolean(r)),
    });
  }
  return results.sort((a, b) => b.score - a.score || b.report.createdAt.localeCompare(a.report.createdAt)).slice(0, options.limit ?? 3);
}
