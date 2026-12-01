/**
 * 공개 현황판 숫자 — 순수 로직
 *
 * 학교 현관 TV·게시판에 띄우는 화면이 쓴다. 공개 목록(학교만 보는 신고·보류 신고는 이미 빠져 있다)만으로 센다.
 * 달 경계는 한국 시간 기준이다.
 */

import { monthKey } from "./monthlyStats";

export interface BoardReport {
  id: string;
  title?: string;
  location: string;
  locationType?: string | null;
  locationDetail?: string | null;
  category: string;
  status: string;
  createdAt: string;
  completedAt?: string | null;
  plannedDate?: string | null;
  meTooCount?: number;
  resolutionPhotos?: Array<{ url: string }>;
}

export interface BoardSummary<T extends BoardReport = BoardReport> {
  month: string;
  /** 이번 달 접수 */
  received: number;
  /** 이번 달 고친 곳 */
  fixed: number;
  /** 이번 달 고친 곳의 평균 처리 일수 (소수 첫째 자리). 없으면 null */
  avgDays: number | null;
  /** 지금 처리 중인 신고 (완료 전 전부) */
  open: number;
  /** 최근 고친 곳 (최근 완료 순) */
  recentFixed: T[];
  /** 지금 고치고 있는 곳 — 고칠 날짜가 정해진 것 먼저, 그다음 처리 중·공감 많은 순 */
  working: T[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
const STAGE: Record<string, number> = { scheduled: 0, in_progress: 1, assigned: 2, reviewing: 3, pending: 4 };

export function summarizeBoard<T extends BoardReport>(reports: T[], now = Date.now(), limit = 6): BoardSummary<T> {
  const month = monthKey(new Date(now).toISOString()) as string;
  const completedThisMonth = reports.filter((r) => r.status === "completed" && monthKey(r.completedAt) === month);
  const durations = completedThisMonth
    .map((r) => (Date.parse(r.completedAt as string) - Date.parse(r.createdAt)) / DAY_MS)
    .filter((days) => Number.isFinite(days) && days >= 0);
  const open = reports.filter((r) => r.status !== "completed");
  return {
    month,
    received: reports.filter((r) => monthKey(r.createdAt) === month).length,
    fixed: completedThisMonth.length,
    avgDays: durations.length ? Math.round((durations.reduce((sum, days) => sum + days, 0) / durations.length) * 10) / 10 : null,
    open: open.length,
    recentFixed: reports
      .filter((r) => r.status === "completed" && r.completedAt)
      .sort((a, b) => String(b.completedAt).localeCompare(String(a.completedAt)))
      .slice(0, limit),
    working: [...open]
      .sort((a, b) => Number(!a.plannedDate) - Number(!b.plannedDate)
        || String(a.plannedDate ?? "").localeCompare(String(b.plannedDate ?? ""))
        || (STAGE[a.status] ?? 9) - (STAGE[b.status] ?? 9)
        || (b.meTooCount ?? 0) - (a.meTooCount ?? 0)
        || b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit),
  };
}

/** "3일 만에" · "하루 만에" · "당일" */
export function fixedInText(createdAt: string, completedAt: string): string {
  const days = Math.floor((Date.parse(completedAt) - Date.parse(createdAt)) / DAY_MS);
  if (!Number.isFinite(days) || days <= 0) return "당일";
  if (days === 1) return "하루 만에";
  return `${days}일 만에`;
}
