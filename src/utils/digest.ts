/**
 * 아침 요약 — 순수 로직
 *
 * 담당 알림을 켠 운영진·교사에게 하루 한 번 "오늘 할 일" 을 숫자로 알려 준다.
 *  - 내 담당: 담당자 칸이 내 계정 이름인 처리할 신고 (그중 기한 지남·오늘 기한·예정일 지남·오늘 고칠 예정)
 *  - 담당자 없는 처리할 신고
 *  - 점검할 곳 (정기 점검 목록에서 오늘이거나 지난 것)
 * 교사는 소속 학교만, 운영진은 모든 학교를 센다. 셀 것이 하나도 없으면 보내지 않는다.
 * 신고 내용은 담지 않는다(잠금 화면에 그대로 보일 수 있다).
 */

import { computeSla } from "./sla";
import { kstToday, plannedOverdue } from "./plannedDate";
import { inspectionState, kstDateOf, type InspectionItem } from "./inspections";

export interface DigestReport {
  schoolId: string | null;
  status: string;
  assignee: string | null;
  riskLevel: string | null;
  createdAt: string;
  completedAt: string | null;
  plannedDate: string | null;
}

export interface DigestAccount {
  name: string;
  /** 교사면 소속 학교. 운영진은 null (모든 학교) */
  schoolId: string | null;
}

export interface MorningDigest {
  mine: number;
  overdue: number;
  dueToday: number;
  plannedLate: number;
  plannedToday: number;
  unassigned: number;
  inspectionsDue: number;
  /** 알림을 눌렀을 때 열 학교 */
  schoolId: string | null;
  body: string;
}

/** reports 는 처리할 수 있는 신고(지우지 않았고 공개 보류가 아닌 것)만 넘긴다. */
export function buildMorningDigest(account: DigestAccount, reports: DigestReport[], inspections: Array<Pick<InspectionItem, "schoolId" | "cycleDays" | "logs">>, now = Date.now()): MorningDigest | null {
  const today = kstToday(now);
  const inScope = <T extends { schoolId: string | null }>(item: T) => !account.schoolId || item.schoolId === account.schoolId;
  const open = reports.filter((report) => inScope(report) && report.status !== "completed");
  const name = account.name.trim();
  const mine = name ? open.filter((report) => report.assignee?.trim() === name) : [];
  const overdue = mine.filter((report) => computeSla(report, now).overdue);
  const dueToday = mine.filter((report) => {
    const sla = computeSla(report, now);
    return !sla.overdue && kstDateOf(sla.dueAt) === today;
  });
  const plannedLate = mine.filter((report) => plannedOverdue(report.plannedDate, report.status, today));
  const plannedToday = mine.filter((report) => report.plannedDate === today);
  const unassigned = open.filter((report) => !report.assignee?.trim());
  const due = inspections.filter((item) => inScope(item) && inspectionState(item, today).state === "due");
  if (mine.length === 0 && unassigned.length === 0 && due.length === 0) return null;

  const detail = [
    overdue.length ? `기한 지남 ${overdue.length}` : "",
    dueToday.length ? `오늘 기한 ${dueToday.length}` : "",
    plannedLate.length ? `예정일 지남 ${plannedLate.length}` : "",
    plannedToday.length ? `오늘 고칠 예정 ${plannedToday.length}` : "",
  ].filter(Boolean).join(" · ");
  const parts = [
    mine.length ? `내 담당 ${mine.length}건${detail ? ` (${detail})` : ""}` : "",
    unassigned.length ? `담당자 없는 신고 ${unassigned.length}건` : "",
    due.length ? `점검할 곳 ${due.length}곳` : "",
  ].filter(Boolean);
  return {
    mine: mine.length,
    overdue: overdue.length,
    dueToday: dueToday.length,
    plannedLate: plannedLate.length,
    plannedToday: plannedToday.length,
    unassigned: unassigned.length,
    inspectionsDue: due.length,
    schoolId: account.schoolId ?? mine[0]?.schoolId ?? unassigned[0]?.schoolId ?? due[0]?.schoolId ?? null,
    body: parts.join(" · "),
  };
}
