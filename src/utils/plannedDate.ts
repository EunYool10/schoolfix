/**
 * 조치 예정일 — "YYYY-MM-DD" 날짜 하나. 시각은 두지 않는다(학교 일정은 날짜 단위).
 * 서버 검사와 화면 표시가 같이 쓴다. 오늘 날짜는 한국 시간 기준이다.
 */

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

/** 한국 날짜 "YYYY-MM-DD" */
export function kstToday(now = Date.now()): string {
  return new Date(now + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** 실제로 있는 날짜인지 (2월 30일 같은 값은 거른다) */
export function isValidDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = DATE_PATTERN.exec(value);
  if (!match) return false;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.toISOString().slice(0, 10) === value;
}

/** 두 날짜 사이 날 수 (b - a) */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
}

/**
 * 운영진이 고를 수 있는 예정일인지 — 오늘부터 1년 안.
 * 이미 정해 둔 날짜(지난 날짜일 수 있다)를 그대로 다시 저장하는 것은 허용한다.
 */
export function plannedDateError(value: string, today = kstToday(), current: string | null = null): string | null {
  if (!isValidDate(value)) return "조치 예정일 형식이 올바르지 않습니다.";
  if (value === current) return null;
  const diff = daysBetween(today, value);
  if (diff < 0) return "조치 예정일은 오늘이나 그 뒤로 골라주세요.";
  if (diff > 365) return "조치 예정일은 1년 안으로 골라주세요.";
  return null;
}

/** "12월 5일 (금)" */
export function formatPlannedDate(value: string): string {
  if (!isValidDate(value)) return value;
  const [, , m, d] = DATE_PATTERN.exec(value) as RegExpExecArray;
  const weekday = WEEKDAYS[new Date(`${value}T00:00:00Z`).getUTCDay()];
  return `${Number(m)}월 ${Number(d)}일 (${weekday})`;
}

/** "12/5" — 목록처럼 좁은 곳에 */
export function shortPlannedDate(value: string): string {
  const match = DATE_PATTERN.exec(value);
  return match ? `${Number(match[2])}/${Number(match[3])}` : value;
}

/** 예정일이 지났는데 아직 처리 완료가 아닌지 */
export function plannedOverdue(plannedDate: string | null | undefined, status: string, today = kstToday()): boolean {
  return Boolean(plannedDate) && status !== "completed" && isValidDate(plannedDate) && daysBetween(plannedDate as string, today) > 0;
}
