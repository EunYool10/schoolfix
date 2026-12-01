/**
 * 알려진 문제 안내 — 순수 로직 (서버와 화면이 같이 쓴다)
 *
 * 운영진·교사가 "3층 화장실 공사 중 (12/10까지)" 처럼 이미 알고 있는 문제를 걸어 두면,
 * 학생이 그 장소를 고를 때 신고 화면에 먼저 보인다. 같은 신고가 처음부터 덜 들어오게 한다.
 */

import { daysBetween, isValidDate, kstToday } from "./plannedDate";

export interface SchoolNotice {
  id: string;
  schoolId: string;
  /** 장소 유형(교실·화장실 …). null 이면 학교 전체 안내 */
  locationType: string | null;
  /** 자세한 위치 (선택) */
  place: string | null;
  text: string;
  /** 이 날까지 보여 준다 ("YYYY-MM-DD", 한국 날짜). null 이면 내릴 때까지 */
  until: string | null;
  createdAt: string;
  /** 올린 사람 이름 — 운영진 화면에만 보여 준다 */
  createdBy?: string | null;
}

/** 학생 화면에 내려 주는 형태 (GET /api/schools/:id/notices) */
export type PublicNotice = Pick<SchoolNotice, "id" | "locationType" | "place" | "text" | "until" | "createdAt">;

export const NOTICE_LIMITS = {
  text: 200,
  place: 100,
  /** 학교 하나에 동시에 걸어 둘 수 있는 안내 수 */
  perSchool: 30,
  /** 기한은 오늘부터 이 날 수 안 */
  maxDays: 180,
  /** 기한이 지난 안내를 운영진 화면에 남겨 두는 날 수 */
  keepEndedDays: 30,
};

export function noticeActive(notice: Pick<SchoolNotice, "until">, today = kstToday()): boolean {
  return !notice.until || daysBetween(today, notice.until) >= 0;
}

/** 이 장소를 고른 학생에게 보여 줄 안내 — 그 장소 안내를 먼저, 학교 전체 안내를 뒤에 */
export function noticesFor<T extends Pick<SchoolNotice, "locationType" | "until" | "createdAt">>(list: T[], locationType: string | null, today = kstToday()): T[] {
  return list
    .filter((notice) => noticeActive(notice, today) && (notice.locationType === null || notice.locationType === locationType))
    .sort((a, b) => Number(a.locationType === null) - Number(b.locationType === null) || b.createdAt.localeCompare(a.createdAt));
}

/** 새 안내 입력 검사. 맞으면 null */
export function noticeInputError(input: { text: string; place: string; until: string | null }, today = kstToday()): string | null {
  if (input.text.length < 2 || input.text.length > NOTICE_LIMITS.text) return `안내 내용을 2~${NOTICE_LIMITS.text}자로 적어주세요.`;
  if (input.place.length > NOTICE_LIMITS.place) return `자세한 위치는 ${NOTICE_LIMITS.place}자까지 적을 수 있습니다.`;
  if (input.until !== null) {
    if (!isValidDate(input.until)) return "언제까지 보여 줄지 날짜를 확인해주세요.";
    const diff = daysBetween(today, input.until);
    if (diff < 0) return "끝나는 날은 오늘이나 그 뒤로 골라주세요.";
    if (diff > NOTICE_LIMITS.maxDays) return `안내는 ${NOTICE_LIMITS.maxDays}일 안으로만 걸어 둘 수 있습니다.`;
  }
  return null;
}

/** 저장할 때 오래전에 끝난 안내는 지운다. */
export function pruneNotices<T extends Pick<SchoolNotice, "until">>(list: T[], today = kstToday()): T[] {
  return list.filter((notice) => !notice.until || daysBetween(notice.until, today) <= NOTICE_LIMITS.keepEndedDays);
}
