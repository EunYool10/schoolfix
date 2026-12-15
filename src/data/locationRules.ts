/**
 * 세부 위치를 묻지 않는 학교·장소 종류 — 신고서에 '세부 위치' 칸이 나오지 않고, 비어 있어도 접수된다.
 *
 * 창의경영고는 복도·운동장을 따로 부르는 이름이 없고 도서관·급식실·체육관은 한 곳뿐이라, 장소 종류만 고르면 된다.
 * 신고서 화면과 서버의 접수 검사가 이 규칙을 함께 쓴다.
 */
const DETAIL_OPTIONAL: Record<string, readonly string[]> = {
  "cem-h": ["복도", "운동장", "도서관", "급식실", "체육관"],
};

/** 장소 목록에서 고르기만 하는 학교 — 목록이 있는 장소에서는 '세부 위치' 칸 대신 목록만 보이고, 목록에 없을 때만 적는다. */
const LIST_ONLY_SCHOOLS: readonly string[] = ["cem-h"];

export function picksFromListOnly(schoolId: string | null | undefined): boolean {
  return Boolean(schoolId) && LIST_ONLY_SCHOOLS.includes(schoolId as string);
}

export function isDetailOptional(schoolId: string | null | undefined, locationType: string | null | undefined): boolean {
  if (!schoolId || typeof locationType !== "string") return false;
  return DETAIL_OPTIONAL[schoolId]?.includes(locationType.trim()) ?? false;
}
