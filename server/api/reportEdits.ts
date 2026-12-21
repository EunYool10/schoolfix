/**
 * 운영진 처리 화면 저장 — 여러 사람이 같은 신고를 열어 두고 저장할 때 서로의 변경을 지우지 않게 한다.
 *
 * 화면은 모든 칸을 한꺼번에 보내므로, 열었을 때의 값(base)과 비교해 실제로 고친 칸만 골라낸다.
 *  - 고치지 않은 칸: 지금 저장된 값을 그대로 둔다.
 *  - 고친 칸인데 그사이 다른 사람도 바꿨으면: 충돌로 알려 준다.
 */

export interface ReportEdits {
  status?: string;
  assignee?: string | null;
  plannedDate?: string | null;
  resolutionNote?: string | null;
  reporterReply?: string | null;
}

const FIELD_LABELS: Record<keyof ReportEdits, string> = {
  status: "처리 상태",
  assignee: "담당자",
  plannedDate: "조치 예정일",
  resolutionNote: "처리 메모",
  reporterReply: "학생 답변",
};

/** 빈 칸은 null·undefined·"" 어느 것으로 와도 같게 본다. */
const textOf = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** base 가 없으면(예전 화면) 보낸 값을 모두 저장한다. */
export function mergeReportEdits(sent: ReportEdits, base: unknown, current: ReportEdits): { edits: ReportEdits; conflicts: string[] } {
  if (!base || typeof base !== "object") return { edits: sent, conflicts: [] };
  const edits: ReportEdits = { ...sent };
  const conflicts: string[] = [];
  for (const field of Object.keys(FIELD_LABELS) as Array<keyof ReportEdits>) {
    if (sent[field] === undefined) continue;
    const mine = textOf(sent[field]);
    const opened = textOf((base as ReportEdits)[field]);
    const saved = textOf(current[field]);
    if (mine === opened) delete edits[field];
    else if (saved !== opened && saved !== mine) conflicts.push(FIELD_LABELS[field]);
  }
  return { edits, conflicts };
}
