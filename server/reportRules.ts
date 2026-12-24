/**
 * 신고 처리 규칙 — 처리 상태·담당자·이력·소유 확인.
 *
 * 저장소를 열지 않는 순수 함수만 둔다. 단건 처리·여러 건 처리·수리 작업 완료가 같은 규칙을 쓴다.
 */

import type { StoredReport, ReportHistoryEntry } from "./types";
import type { StoredPhoto } from "./api/photoStore";

/** 이력이 끝없이 늘어나지 않게 최근 것만 남긴다. */
const MAX_HISTORY = 100;

/** 처리 상태를 바꾸고 이력과 단계별 시각을 남긴다. 단건 처리와 여러 건 처리가 같이 쓴다. */
export function applyStatus(report: StoredReport, status: StoredReport["status"], actor: Pick<ReportHistoryEntry, "actor" | "actorName">, now: string) {
  if (report.status !== status) addHistory(report, { ...actor, action: "status", from: report.status, to: status }, now);
  report.status = status;
  if (status === "reviewing" && !report.reviewedAt) report.reviewedAt = now;
  if (status === "assigned" && !report.assignedAt) report.assignedAt = now;
  if (status === "scheduled" && !report.scheduledAt) report.scheduledAt = now;
  if (status === "in_progress" && !report.inProgressAt) report.inProgressAt = now;
  if (status === "completed" && !report.completedAt) report.completedAt = now;
  // 완료를 되돌리면 완료 시각도 지운다. 남겨 두면 다시 완료할 때 옛 시각이 유지되어
  // 처리 시간·월별 완료 수·만족도 재응답 판단이 틀어진다.
  if (status !== "completed") report.completedAt = null;
}

/** 담당자를 바꾼다. 바뀌었으면 true (새 담당자에게 알림을 보낼 때 쓴다) */
export function applyAssignee(report: StoredReport, assignee: string, actor: Pick<ReportHistoryEntry, "actor" | "actorName">, now: string): boolean {
  const changed = (report.assignee ?? "") !== assignee;
  if (changed) addHistory(report, { ...actor, action: "assignee", from: report.assignee ?? null, to: assignee || null }, now);
  report.assignee = assignee || null;
  return changed;
}

export function addHistory(report: StoredReport, entry: Omit<ReportHistoryEntry, "at">, at = new Date().toISOString()) {
  report.history = [...(report.history ?? []), { at, ...entry }].slice(-MAX_HISTORY);
}

/** 이 신고의 소유 토큰 해시들 (접수 기기 + 확인 코드로 연결한 기기) */
export function reportOwnerHashes(report: StoredReport): string[] {
  return [report.ownerTokenHash ?? "", ...(report.extraOwnerTokenHashes ?? [])].filter(Boolean);
}

export function ownsReport(report: StoredReport, hashes: Set<string>): boolean {
  return reportOwnerHashes(report).some((hash) => hashes.has(hash));
}

/** 처리 상태 값 — 들어온 값이 이 안에 있는지 확인할 때 쓴다 */
export const STATUS_VALUES = ["pending", "reviewing", "assigned", "scheduled", "in_progress", "completed"];

/** 신고에 딸린 사진 전부 (본문 + 학생이 덧붙인 설명 + 고친 뒤 사진) */
export function allPhotosOf(report: StoredReport): StoredPhoto[] {
  return [...(report.photos ?? []), ...(report.followups ?? []).flatMap((followup) => followup.photos ?? []), ...(report.resolutionPhotos ?? [])];
}
