/**
 * 다시 고장 난 곳 찾기 — 순수 로직 (서버와 테스트가 같이 쓴다)
 *
 * 처리 완료한 지 RECURRENCE_DAYS 일 안에 같은 곳에서 같은 종류의 문제가 다시 신고되면
 * "다시 고장 난 곳" 으로 보고, 앞서 완료한 신고를 알려 준다. 운영진 화면에만 보여 준다.
 *
 * 같은 곳으로 보는 기준
 *  - 장소 유형(교실·화장실 …)과 문제 종류가 같아야 한다.
 *  - 세부 위치·건물·층·반·호실 단어(두 글자 이상, 장소 유형 이름은 빼고)가 두 개 이상 겹치거나
 *    짧은 쪽 단어가 모두 겹쳐야 하고,
 *  - 둘 다 세부 위치를 안 적었다면 같은 세부 장소(공식 위치 id)를 골랐어야 한다.
 * 세부 위치가 한쪽에만 있으면 같은 곳인지 알 수 없어 보지 않는다(너무 많이 걸리지 않게).
 */

import { candidatePlaceText, placeTokens } from "./similarReports";

export const RECURRENCE_DAYS = 30;

export interface RecurrenceCandidate {
  id: string;
  schoolId?: string | null;
  title?: string | null;
  status: string;
  moderationStatus?: string | null;
  deletedAt?: string | null;
  locationType?: string | null;
  location: string;
  locationId?: string | null;
  category: string;
  locationDetail?: string | null;
  buildingName?: string | null;
  floor?: string | null;
  className?: string | null;
  roomName?: string | null;
  completedAt?: string | null;
  createdAt: string;
}

export interface Recurrence {
  /** 앞서 처리 완료한 신고 */
  id: string;
  title: string;
  completedAt: string;
  /** 완료 뒤 며칠 만에 다시 신고됐는지 (0 = 같은 날) */
  days: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** 세부 위치 단어 — 장소 유형 이름("화장실" 등)은 모든 신고에 들어가므로 뺀다. */
function detailTokens(report: RecurrenceCandidate): Set<string> {
  const type = (report.locationType || report.location).toLowerCase();
  const tokens = placeTokens(candidatePlaceText(report));
  tokens.delete(type);
  return tokens;
}

export function samePlace(a: RecurrenceCandidate, b: RecurrenceCandidate): boolean {
  if ((a.locationType || a.location) !== (b.locationType || b.location)) return false;
  const mine = detailTokens(a);
  const theirs = detailTokens(b);
  if (mine.size === 0 && theirs.size === 0) return Boolean(a.locationId) && a.locationId === b.locationId;
  if (mine.size === 0 || theirs.size === 0) return false;
  // "2층" 하나만 겹치는 것(본관 2층 남자 / 별관 2층 여자)은 다른 곳으로 본다.
  // 두 단어 이상 겹치거나, 짧은 쪽 단어가 모두 겹쳐야("정수기" / "1층 정수기 옆") 같은 곳이다.
  let shared = 0;
  for (const token of mine) if (theirs.has(token)) shared += 1;
  return shared >= 2 || (shared > 0 && shared === Math.min(mine.size, theirs.size));
}

/** 이 신고 바로 앞에 같은 곳에서 처리 완료한 신고. 없으면 null */
export function findRecurrence(report: RecurrenceCandidate, all: RecurrenceCandidate[], days = RECURRENCE_DAYS): Recurrence | null {
  const created = Date.parse(report.createdAt);
  if (!Number.isFinite(created)) return null;
  let best: { item: RecurrenceCandidate; done: number } | null = null;
  for (const item of all) {
    if (item.id === report.id || item.deletedAt || item.moderationStatus === "held") continue;
    if (item.status !== "completed" || !item.completedAt) continue;
    if ((item.schoolId ?? null) !== (report.schoolId ?? null) || item.category !== report.category) continue;
    const done = Date.parse(item.completedAt);
    if (!Number.isFinite(done) || done > created || created - done > days * DAY_MS) continue;
    if (Date.parse(item.createdAt) >= created) continue;
    if (!samePlace(report, item)) continue;
    if (!best || done > best.done) best = { item, done };
  }
  if (!best) return null;
  return {
    id: best.item.id,
    title: best.item.title || `${best.item.locationType || best.item.location} ${best.item.category}`,
    completedAt: best.item.completedAt as string,
    days: Math.floor((created - best.done) / DAY_MS),
  };
}
