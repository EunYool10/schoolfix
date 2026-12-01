/**
 * 정기 점검 목록 — 순수 로직 (서버와 화면이 같이 쓴다)
 *
 * 소화기·비상구 표시등·정수기 필터처럼 주기적으로 볼 곳을 항목으로 만들고, 점검할 때마다 결과를 남긴다.
 * 마지막 점검일 + 주기 = 다음 점검일. 한 번도 점검하지 않았으면 바로 점검할 곳이다. 날짜는 한국 날짜 기준이다.
 */

import { daysBetween, kstToday } from "./plannedDate";

export interface InspectionLog {
  at: string;
  /** 점검한 사람 (계정 표시 이름 또는 공용 계정 표시) */
  by: string;
  result: "ok" | "issue";
  note: string | null;
  /** 문제가 있어 신고로 등록했으면 그 접수번호 */
  reportId: string | null;
}

export interface InspectionItem {
  id: string;
  schoolId: string;
  name: string;
  /** 장소 유형(교실·화장실 …). null 이면 정하지 않음 */
  locationType: string | null;
  place: string | null;
  cycleDays: number;
  createdAt: string;
  createdBy: string;
  /** 최근 것부터 INSPECTION_LIMITS.logs 개 */
  logs: InspectionLog[];
}

export const INSPECTION_CYCLES: Array<{ days: number; label: string }> = [
  { days: 7, label: "매주" },
  { days: 14, label: "2주마다" },
  { days: 30, label: "매달" },
  { days: 90, label: "3개월마다" },
  { days: 180, label: "6개월마다" },
  { days: 365, label: "1년마다" },
];

export const INSPECTION_LIMITS = { name: 60, place: 100, note: 300, perSchool: 100, logs: 5 };

/** 화면에서 이름 칸에 띄워 줄 흔한 점검 항목 */
export const COMMON_INSPECTIONS = ["소화기", "비상구 유도등", "자동심장충격기(AED)", "정수기 필터", "화재 감지기", "비상 손전등", "난간·계단 미끄럼 방지", "운동장 놀이·체육 기구", "전기 분전함", "가스 차단기"];

export function cycleLabel(days: number): string {
  return INSPECTION_CYCLES.find((cycle) => cycle.days === days)?.label ?? `${days}일마다`;
}

/** ISO 시각의 한국 날짜 */
export function kstDateOf(iso: string): string {
  return kstToday(Date.parse(iso));
}

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export interface InspectionState {
  /** 마지막 점검 (없으면 null) */
  last: InspectionLog | null;
  /** 다음 점검일 "YYYY-MM-DD" */
  dueDate: string;
  /** 다음 점검일까지 남은 날 (지났으면 음수) */
  daysLeft: number;
  /** due: 오늘이거나 지남 · soon: 3일 안 · ok: 여유 있음 */
  state: "due" | "soon" | "ok";
}

export function inspectionState(item: Pick<InspectionItem, "cycleDays" | "logs">, today = kstToday()): InspectionState {
  const last = item.logs[0] ?? null;
  const dueDate = last ? addDays(kstDateOf(last.at), item.cycleDays) : today;
  const daysLeft = daysBetween(today, dueDate);
  return { last, dueDate, daysLeft, state: daysLeft <= 0 ? "due" : daysLeft <= 3 ? "soon" : "ok" };
}

/** 점검할 곳이 먼저, 그다음 다음 점검일이 가까운 순 */
export function sortInspections<T extends Pick<InspectionItem, "cycleDays" | "logs" | "name">>(items: T[], today = kstToday()): T[] {
  return [...items].sort((a, b) => inspectionState(a, today).daysLeft - inspectionState(b, today).daysLeft || a.name.localeCompare(b.name, "ko"));
}

export function inspectionInputError(input: { name: string; place: string; cycleDays: number }): string | null {
  if (input.name.length < 2 || input.name.length > INSPECTION_LIMITS.name) return `점검 항목 이름을 2~${INSPECTION_LIMITS.name}자로 적어주세요.`;
  if (input.place.length > INSPECTION_LIMITS.place) return `자세한 위치는 ${INSPECTION_LIMITS.place}자까지 적을 수 있습니다.`;
  if (!INSPECTION_CYCLES.some((cycle) => cycle.days === input.cycleDays)) return "점검 주기를 골라주세요.";
  return null;
}

/** 새 점검 결과를 맨 앞에 넣고 오래된 것을 잘라낸다. */
export function appendInspectionLog(logs: InspectionLog[], log: InspectionLog): InspectionLog[] {
  return [log, ...logs].slice(0, INSPECTION_LIMITS.logs);
}
