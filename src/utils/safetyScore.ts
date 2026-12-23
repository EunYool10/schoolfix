/**
 * 시설 관리 지표 (100점) — 순수 로직 (서버·화면·테스트가 같이 쓴다)
 *
 * 다섯 항목을 각각 0~100점으로 매기고, 기록이 충분한 항목만 똑같은 비중으로 평균 낸다.
 * 기록이 충분한 항목이 MIN_ITEMS_FOR_TOTAL 개보다 적으면 종합 점수를 확정하지 않는다.
 * 모든 값은 넘겨받은 신고·점검 기록에서만 계산한다(추정값을 채워 넣지 않는다).
 *
 *  1. 긴급 신고 처리율   기한(1일)이 지났거나 끝난 긴급 신고 중 처리 완료 비율 — 비율 그대로 점수
 *  2. 평균 처리 시간     기간 안에 처리 완료한 신고의 접수→완료 평균. 2일 이하 100점, 14일 이상 0점, 그 사이는 고르게
 *  3. 재고장 발생률      고친 뒤 30일이 지났거나 그 안에 다시 신고된 완료 신고 중 다시 고장 난 비율. 0% 100점, 40% 이상 0점
 *  4. 정기 점검 이행률   정기 점검 항목 중 다음 점검일을 넘기지 않은 비율 — 비율 그대로 점수
 *  5. 처리 기한 준수율   기간 안에 완료한 신고 + 기한이 지난 미완료 신고 중 기한 안에 끝낸 비율 — 비율 그대로 점수
 */

import { computeSla, slaDays } from "./sla";
import { findRecurrence, RECURRENCE_DAYS, type RecurrenceCandidate } from "./recurrence";
import { daysBetween, kstToday } from "./plannedDate";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

export const SCORE_PERIOD_DAYS = [30, 90, 180, 365] as const;
export const MIN_ITEMS_FOR_TOTAL = 3;

export interface ScoreReport extends RecurrenceCandidate {
  riskLevel?: string | null;
}

export interface ScoreInspection {
  cycleDays: number;
  createdAt: string;
  logs: Array<{ at: string }>;
}

export type ScoreKey = "urgent" | "speed" | "refault" | "inspection" | "deadline";

export interface ScoreItem {
  key: ScoreKey;
  label: string;
  /** 0~100. 기록이 모자라면 null */
  score: number | null;
  /** "12건 중 11건 (92%)" 처럼 실제 숫자 */
  value: string;
  /** 계산 방법 */
  rule: string;
  /** 계산에 쓴 건수와 필요한 최소 건수 */
  sample: number;
  minSample: number;
}

export interface SafetyScore {
  periodDays: number;
  score: number | null;
  grade: "우수" | "양호" | "보통" | "개선 필요" | null;
  items: ScoreItem[];
  /** 점수를 확정하지 않은 이유 */
  pending: string | null;
}

export const SCORE_MIN_SAMPLE: Record<ScoreKey, number> = { urgent: 3, speed: 5, refault: 5, inspection: 3, deadline: 5 };

const pct = (part: number, whole: number) => Math.round((part / whole) * 100);
const clamp = (value: number) => Math.max(0, Math.min(100, Math.round(value)));

export function gradeOf(score: number): SafetyScore["grade"] {
  return score >= 90 ? "우수" : score >= 75 ? "양호" : score >= 60 ? "보통" : "개선 필요";
}

export function computeSafetyScore(all: ScoreReport[], inspections: ScoreInspection[], options: { now?: number; periodDays?: number } = {}): SafetyScore {
  const now = options.now ?? Date.now();
  const periodDays = options.periodDays ?? 90;
  const since = now - periodDays * DAY_MS;
  const reports = all.filter((r) => r.moderationStatus !== "held" && !r.deletedAt);
  const inPeriod = (iso: string | null | undefined) => Boolean(iso) && Date.parse(iso as string) >= since && Date.parse(iso as string) <= now;
  const items: ScoreItem[] = [];
  const sla = (r: ScoreReport) => computeSla({ riskLevel: r.riskLevel, status: r.status, createdAt: r.createdAt, completedAt: r.completedAt }, now);

  // 1. 긴급 신고 처리율
  {
    const urgent = reports.filter((r) => r.riskLevel === "긴급" && inPeriod(r.createdAt));
    const eligible = urgent.filter((r) => r.status === "completed" || now > Date.parse(r.createdAt) + slaDays("긴급") * DAY_MS);
    const done = eligible.filter((r) => r.status === "completed").length;
    const enough = eligible.length >= SCORE_MIN_SAMPLE.urgent;
    items.push({
      key: "urgent",
      label: "긴급 신고 처리율",
      score: enough ? pct(done, eligible.length) : null,
      value: eligible.length ? `${eligible.length}건 중 ${done}건 처리 (${pct(done, eligible.length)}%)` : "해당 신고 없음",
      rule: "기한(1일)이 지났거나 이미 끝난 긴급 신고 중 처리 완료 비율",
      sample: eligible.length,
      minSample: SCORE_MIN_SAMPLE.urgent,
    });
  }

  const completed = reports.filter((r) => r.status === "completed" && inPeriod(r.completedAt));

  // 2. 평균 처리 시간
  {
    const hours = completed.map((r) => (Date.parse(r.completedAt as string) - Date.parse(r.createdAt)) / HOUR_MS).filter((h) => Number.isFinite(h) && h >= 0);
    const avg = hours.length ? hours.reduce((s, h) => s + h, 0) / hours.length : null;
    const enough = hours.length >= SCORE_MIN_SAMPLE.speed;
    const days = avg === null ? null : avg / 24;
    items.push({
      key: "speed",
      label: "평균 처리 시간",
      score: enough && days !== null ? clamp(100 - ((days - 2) / 12) * 100) : null,
      value: avg === null ? "처리 완료 없음" : `${hours.length}건 평균 ${avg < 48 ? `${Math.round(avg)}시간` : `${(avg / 24).toFixed(1)}일`}`,
      rule: "접수부터 완료까지 평균. 2일 이하 100점, 14일 이상 0점",
      sample: hours.length,
      minSample: SCORE_MIN_SAMPLE.speed,
    });
  }

  // 3. 재고장 발생률
  {
    // findRecurrence 는 같은 학교·같은 종류만 보므로 미리 나눠 넘긴다(결과는 같고 훨씬 빠르다).
    const groups = new Map<string, ScoreReport[]>();
    for (const r of reports) {
      const key = `${r.schoolId ?? ""}\u0000${r.category}`;
      const list = groups.get(key);
      if (list) list.push(r); else groups.set(key, [r]);
    }
    const recurred = new Set<string>();
    for (const group of groups.values()) {
      const done = group.filter((r) => r.status === "completed");
      if (done.length === 0) continue;
      for (const r of group) {
        const found = findRecurrence(r, done);
        if (found) recurred.add(found.id);
      }
    }
    const eligible = completed.filter((r) => recurred.has(r.id) || now - Date.parse(r.completedAt as string) >= RECURRENCE_DAYS * DAY_MS);
    const again = eligible.filter((r) => recurred.has(r.id)).length;
    const enough = eligible.length >= SCORE_MIN_SAMPLE.refault;
    items.push({
      key: "refault",
      label: "재고장 발생률",
      score: enough ? clamp(100 - (again / eligible.length) * 250) : null,
      value: eligible.length ? `${eligible.length}건 중 ${again}건 다시 고장 (${pct(again, eligible.length)}%)` : "판단할 완료 신고 없음",
      rule: `고친 뒤 ${RECURRENCE_DAYS}일 안에 같은 곳·같은 종류로 다시 신고된 비율. 0% 100점, 40% 이상 0점 (고친 지 ${RECURRENCE_DAYS}일이 안 된 신고는 다시 고장 나지 않았으면 아직 세지 않음)`,
      sample: eligible.length,
      minSample: SCORE_MIN_SAMPLE.refault,
    });
  }

  // 4. 정기 점검 이행률
  {
    const today = kstToday(now);
    const onTime = inspections.filter((item) => {
      const last = item.logs[0]?.at ?? item.createdAt;
      const due = new Date(Date.parse(`${kstToday(Date.parse(last))}T00:00:00Z`) + item.cycleDays * DAY_MS).toISOString().slice(0, 10);
      return daysBetween(today, due) >= 0;
    }).length;
    const enough = inspections.length >= SCORE_MIN_SAMPLE.inspection;
    items.push({
      key: "inspection",
      label: "정기 점검 이행률",
      score: enough ? pct(onTime, inspections.length) : null,
      value: inspections.length ? `${inspections.length}개 항목 중 ${onTime}개 제때 점검 (${pct(onTime, inspections.length)}%)` : "점검 항목 없음",
      rule: "정기 점검 항목 중 다음 점검일(마지막 점검 + 주기)을 넘기지 않은 비율",
      sample: inspections.length,
      minSample: SCORE_MIN_SAMPLE.inspection,
    });
  }

  // 5. 처리 기한 준수율
  {
    const onTime = completed.filter((r) => sla(r).completedLate === false).length;
    const lateDone = completed.filter((r) => sla(r).completedLate === true).length;
    const openLate = reports.filter((r) => r.status !== "completed" && inPeriod(r.createdAt) && sla(r).overdue).length;
    const whole = onTime + lateDone + openLate;
    const enough = whole >= SCORE_MIN_SAMPLE.deadline;
    items.push({
      key: "deadline",
      label: "처리 기한 준수율",
      score: enough ? pct(onTime, whole) : null,
      value: whole ? `${whole}건 중 ${onTime}건 기한 안 (${pct(onTime, whole)}%)${openLate ? ` · 기한 지난 미완료 ${openLate}건` : ""}` : "해당 신고 없음",
      rule: "기간 안에 완료한 신고와 기한이 지난 미완료 신고 중 기한(긴급 1일·높음 3일·중간 7일·낮음 14일) 안에 끝낸 비율",
      sample: whole,
      minSample: SCORE_MIN_SAMPLE.deadline,
    });
  }

  const scored = items.filter((item) => item.score !== null);
  if (scored.length < MIN_ITEMS_FOR_TOTAL) {
    return {
      periodDays,
      score: null,
      grade: null,
      items,
      pending: `기록이 충분한 항목이 ${scored.length}개라 종합 점수를 정하지 않았습니다. ${MIN_ITEMS_FOR_TOTAL}개 이상이어야 합니다.`,
    };
  }
  const score = Math.round(scored.reduce((sum, item) => sum + (item.score as number), 0) / scored.length);
  return { periodDays, score, grade: gradeOf(score), items, pending: null };
}
