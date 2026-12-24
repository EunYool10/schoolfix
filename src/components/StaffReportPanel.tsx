import { useEffect, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Ban, Check, ChevronDown, ChevronUp, Clock, Combine, EyeOff, HandHeart, History, ImagePlus, Loader2, MessageSquarePlus, NotebookPen, Printer, Repeat, Save, ShieldAlert, Trash2, UserCheck, Volume2, X } from "lucide-react";
import { RISK_LEVEL_MAP, STATUS_MAP, type ReportHistoryEntry, type StaffReport } from "../types";
import { computeSla, slaLabel, type SlaState } from "../utils/sla";
import { formatNoise } from "../utils/noise";
import { formatPlannedDate, kstToday, plannedOverdue, shortPlannedDate } from "../utils/plannedDate";
import { PhotoGallery } from "./PhotoGallery";

/*
 * 운영진 "신고 관리" 화면의 목록 한 줄(StaffReportRow)과 오른쪽 상세 패널(StaffReportDrawer).
 * 목록은 훑어보기만 하고, 처리 입력·사진·이력은 줄을 눌러 연 패널에서 한다.
 */

/** 자동 갱신으로 알게 된 새 소식 — 새 신고, 또는 학생이 덧붙인 설명 */
export type Freshness = "new" | "followup";

/** 줄 왼쪽 막대 — 위험도가 높을수록 진한 색 */
const RISK_BAR: Record<string, string> = { 긴급: "bg-rose-500", 높음: "bg-orange-400", 중간: "bg-amber-300", 낮음: "bg-slate-300" };

const ACTOR_LABEL: Record<ReportHistoryEntry["actor"], string> = { staff: "운영진", teacher: "교사", reporter: "신고자", system: "시스템" };

function actorLabel(entry: ReportHistoryEntry) {
  const role = ACTOR_LABEL[entry.actor] ?? entry.actor;
  return entry.actorName ? `${role} · ${entry.actorName}` : role;
}

function statusLabel(value?: string | null) {
  if (!value) return "-";
  return STATUS_MAP[value as keyof typeof STATUS_MAP]?.label ?? value;
}

export function describeHistory(entry: Pick<ReportHistoryEntry, "action" | "from" | "to">): string {
  switch (entry.action) {
    case "status": return `상태 ${statusLabel(entry.from)} → ${statusLabel(entry.to)}`;
    case "assignee": return `담당자 ${entry.from || "미지정"} → ${entry.to || "미지정"}`;
    case "reply": return `학생 답변 ${entry.to ?? "변경"}`;
    case "moderation": return entry.to === "approved" ? "안전성 검토 승인·공개" : "안전성 검토에서 삭제";
    case "feedback": return `만족도 응답: ${entry.to}`;
    case "spam": return "장난 신고로 처리";
    case "delete": return `삭제 — 사유: ${entry.to ?? "-"}`;
    case "restore": return "삭제한 신고 되살림";
    case "followup": return entry.to ?? "추가 설명";
    case "verify": return entry.to ?? "공감 학생 확인";
    case "merge": return `중복 신고 합침 — ${entry.from ?? "-"} → ${entry.to ?? "-"}`;
    case "plan": return entry.to ? `조치 예정일 ${entry.from ? `${shortPlannedDate(entry.from)} → ` : ""}${formatPlannedDate(entry.to)}` : "조치 예정일 지움";
    case "photo": return entry.to ?? "고친 뒤 사진";
    case "visibility": return `공개 범위 ${entry.from ?? "공개"} → ${entry.to ?? "학교만 보기"}`;
    case "inspection": return entry.to ?? "정기 점검에서 등록";
    case "map": return entry.to ?? "학교 지도 위치 지정";
    case "workorder": return entry.to ?? "수리 작업";
    default: return entry.action;
  }
}

export function reportPlace(report: StaffReport) {
  return [report.locationType || report.location, report.locationDetail, report.buildingName, report.floor, report.department, report.grade ? `${report.grade}학년` : null, report.className, report.roomName].filter(Boolean).join(" · ");
}

/** 처리 기한 글자 색 — 지났으면 빨강, 하루 남았으면 주황 */
function slaTone(sla: SlaState) {
  if (sla.overdue) return "font-bold text-rose-600";
  if (sla.daysLeft !== null && sla.daysLeft <= 1) return "font-semibold text-amber-700";
  if (sla.completedLate) return "text-rose-600";
  return "text-slate-500";
}

const shortDate = (iso: string) => new Date(iso).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** 자주 쓰는 문구 — note: 처리 메모(공개), reply: 신고한 학생에게만 보이는 답변 */
export interface ReplyTemplate {
  id: string;
  kind: "note" | "reply";
  text: string;
}

const COLUMNS = "md:grid-cols-[4.5rem_minmax(0,1fr)_6.5rem_7rem_9rem]";

interface HeaderProps {
  /** 보이는 신고 중 고를 수 있는 것이 모두 골라졌는지 / 일부만 골라졌는지 */
  allChecked: boolean;
  someChecked: boolean;
  onCheckAll: (checked: boolean) => void;
}

/** 목록 위 열 이름과 "모두 고르기" */
export function StaffReportListHeader({ allChecked, someChecked, onCheckAll }: HeaderProps) {
  return (
    <div className="flex items-center border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
      <label className="flex w-11 shrink-0 cursor-pointer items-center justify-center self-stretch pl-1" title="보이는 신고 모두 고르기">
        <input type="checkbox" checked={allChecked} ref={(el) => { if (el) el.indeterminate = someChecked && !allChecked; }} onChange={(event) => onCheckAll(event.target.checked)} aria-label="보이는 신고 모두 고르기" className="h-4 w-4 accent-blue-600" />
      </label>
      <div className={`grid flex-1 grid-cols-1 gap-x-4 py-2.5 pr-4 ${COLUMNS}`}>
        <span className="md:hidden">보이는 신고 모두 고르기</span>
        <span className="hidden md:block">위험도</span><span className="hidden md:block">신고</span><span className="hidden md:block">상태</span><span className="hidden md:block">처리 기한</span><span className="hidden md:block">담당자</span>
      </div>
    </div>
  );
}

interface RowProps {
  report: StaffReport;
  fresh?: Freshness;
  selected: boolean;
  onOpen: () => void;
  /** 여러 건 처리용 체크 상태 */
  checked: boolean;
  onCheck: (checked: boolean) => void;
}

export function StaffReportRow({ report, fresh, selected, onOpen, checked, onCheck }: RowProps) {
  const sla = computeSla(report);
  const held = report.moderationStatus === "held";
  const status = STATUS_MAP[report.status];
  const risk = report.riskLevel ? RISK_LEVEL_MAP[report.riskLevel] : null;
  const riskText = <span className={`font-semibold ${risk ? risk.textColor : "text-slate-400"}`}>{report.riskLevel ?? "분석 대기"}</span>;
  const slaText = held ? <span className="text-amber-700">공개 전 검토</span> : <span className={slaTone(sla)}>{slaLabel(sla)}</span>;
  const followups = report.followups?.length ?? 0;
  const planLate = plannedOverdue(report.plannedDate, report.status);
  return (
    <li className={`relative flex ${selected ? "bg-blue-50" : checked ? "bg-blue-50/50" : "hover:bg-slate-50"}`}>
      <span aria-hidden="true" className={`absolute inset-y-0 left-0 w-1 ${held ? "bg-amber-400" : report.riskLevel ? RISK_BAR[report.riskLevel] : "bg-slate-200"}`} />
      <label className={`flex w-11 shrink-0 items-center justify-center pl-1 ${held ? "cursor-not-allowed opacity-40" : "cursor-pointer"}`} title={held ? "공개 전 검토 중인 신고는 하나씩 처리해요" : "여러 건 처리에 고르기"}>
        <input type="checkbox" checked={checked} disabled={held} onChange={(event) => onCheck(event.target.checked)} aria-label={`${report.title || report.id} 고르기`} className="h-4 w-4 accent-blue-600" />
      </label>
      <button
        type="button"
        onClick={onOpen}
        aria-current={selected ? "true" : undefined}
        className={`grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 py-3.5 pr-4 text-left ${COLUMNS}`}
      >
        <span className="hidden text-sm md:block">{riskText}</span>
        <span className="min-w-0">
          <span className="flex min-w-0 items-center gap-2">
            {fresh === "new" && <span className="shrink-0 text-xs font-bold text-blue-700">새 신고</span>}
            {fresh === "followup" && <span className="shrink-0 text-xs font-bold text-indigo-700">새 추가 설명</span>}
            {report.recurrence && report.status !== "completed" && <span className="inline-flex shrink-0 items-center gap-0.5 text-xs font-bold text-rose-700" title={`${report.recurrence.id}를 처리 완료한 뒤 ${report.recurrence.days}일 만에 같은 곳에서 다시 신고됐어요`}><Repeat className="h-3 w-3" />다시 고장</span>}
            {report.visibility === "private" && <span className="inline-flex shrink-0 items-center gap-0.5 text-xs font-bold text-slate-600" title="학교만 보는 신고 — 공개 목록에 없어요"><EyeOff className="h-3 w-3" />학교만</span>}
            {report.source === "inspection" && <span className="shrink-0 text-xs font-bold text-teal-700" title="정기 점검에서 찾아 등록한 신고">점검</span>}
            <span className="truncate text-[15px] font-bold text-slate-900">{report.title || "시설 문제 신고"}</span>
          </span>
          <span className="mt-0.5 flex min-w-0 items-center gap-x-2 text-[13px] text-slate-500">
            <span className="shrink-0 md:hidden">{riskText}</span>
            <span className="truncate">{reportPlace(report)} · {report.category}</span>
            {(report.meTooCount ?? 0) > 0 && <span className="inline-flex shrink-0 items-center gap-0.5 font-semibold text-rose-600" title="나도 겪었어요"><HandHeart className="h-3 w-3" />{report.meTooCount}</span>}
            {followups > 0 && <span className="inline-flex shrink-0 items-center gap-0.5 font-semibold text-indigo-700" title="학생이 덧붙인 설명"><MessageSquarePlus className="h-3 w-3" />{followups}</span>}
            {(report.staffNotes?.length ?? 0) > 0 && <span className="inline-flex shrink-0 items-center gap-0.5 font-semibold text-slate-600" title="내부 메모"><NotebookPen className="h-3 w-3" />{report.staffNotes!.length}</span>}
          </span>
          <span className="mt-0.5 flex gap-x-2 text-[13px] md:hidden">{slaText}<span className="truncate text-slate-500">{report.assignee ? `담당 ${report.assignee}` : "담당자 미지정"}</span></span>
        </span>
        <span className="justify-self-end text-right md:justify-self-start md:text-left">
          <span className={`inline-flex items-center gap-1.5 text-sm font-semibold ${held ? "text-amber-700" : status.textColor}`}>
            <span className={`h-2 w-2 shrink-0 rounded-full ${held ? "bg-amber-400" : status.dotClass}`} />{held ? "검토 대기" : status.label}
          </span>
          {!held && report.plannedDate && report.status !== "completed" && (
            <span className={`block text-xs ${planLate ? "font-semibold text-rose-600" : "text-slate-500"}`}>{planLate ? `예정일 ${shortPlannedDate(report.plannedDate)} 지남` : `${shortPlannedDate(report.plannedDate)} 예정`}</span>
          )}
        </span>
        <span className="hidden text-sm md:block">{slaText}</span>
        <span className={`hidden truncate text-sm md:block ${report.assignee ? "text-slate-700" : "text-slate-400"}`}>{report.assignee || "미지정"}</span>
      </button>
    </li>
  );
}

interface DrawerProps {
  report: StaffReport;
  /** 지금 목록에서의 위치. 목록 밖 신고(필터에서 빠짐)면 null */
  position: { index: number; total: number } | null;
  onPrev?: () => void;
  onNext?: () => void;
  onClose: () => void;
  role: "staff" | "teacher";
  canDelete: boolean;
  deleteHint: string;
  busy: boolean;
  error: string;
  notice: string;
  onSave: (event: FormEvent<HTMLFormElement>) => void;
  onModerate: (action: "approve" | "reject") => void;
  onSpam: () => void;
  onDelete: (event: FormEvent<HTMLFormElement>) => void;
  onPrint: () => void;
  /** 자주 쓰는 문구 */
  templates: ReplyTemplate[];
  /** 합칠 수 있는 원래 신고 후보 (같은 학교의 공개된 신고) */
  mergeCandidates: StaffReport[];
  onMerge: (targetId: string) => void;
  /** 다른 신고를 패널에 연다 (다시 고장 난 곳의 지난 신고) */
  onOpenReport: (id: string) => void;
  /** 담당자 칸 자동완성 목록(datalist) id */
  assigneeListId: string;
  /** 개인 계정 이름 — "나에게 맡기기" 에 쓴다. 공용 계정이면 없다. */
  myName?: string | null;
  /** 고친 뒤 사진 */
  photoBusy: boolean;
  onUploadPhotos: (files: File[]) => void;
  onDeletePhoto: (url: string) => void;
  /** 공개된 신고를 학교만 보기로 바꾸기 */
  onMakePrivate: () => void;
  /** 내부 메모 */
  notes: {
    busy: boolean;
    myAccountId: string | null;
    isAdmin: boolean;
    /** 저장되면 true */
    onAdd: (text: string) => Promise<boolean>;
    onDelete: (noteId: string) => void;
  };
  /** 시설 관리 칸 — 학교 지도 위치 · 수리 작업 · 비슷한 신고 */
  facility?: ReactNode;
}

/** 운영진·교사끼리만 보는 메모. 학생 화면·작업 요청서에는 나가지 않는다. */
function StaffNotes({ report, notes }: { report: StaffReport; notes: DrawerProps["notes"] }) {
  const [text, setText] = useState("");
  const list = report.staffNotes ?? [];
  useEffect(() => { setText(""); }, [report.id]);
  return (
    <section aria-label="내부 메모" className="border-t border-slate-200 px-5 py-5 sm:px-6">
      <h3 className="flex items-center gap-1.5 text-xs font-semibold text-slate-500"><NotebookPen className="h-3.5 w-3.5" />내부 메모 {list.length}건 <span className="font-normal text-slate-400">· 운영진·교사만 봐요 (학생 화면·작업 요청서에 안 나가요)</span></h3>
      {list.length > 0 && (
        <ul className="mt-3 space-y-2.5">
          {list.map((note) => {
            const canDelete = (notes.myAccountId && note.accountId === notes.myAccountId) || notes.isAdmin;
            return (
              <li key={note.id} className="rounded-lg border border-amber-100 bg-amber-50/60 px-3 py-2 text-sm">
                <div className="flex items-start gap-2">
                  <p className="min-w-0 flex-1 whitespace-pre-wrap leading-relaxed text-slate-800">{note.text}</p>
                  {canDelete && <button type="button" disabled={notes.busy} onClick={() => notes.onDelete(note.id)} aria-label="메모 지우기" className="shrink-0 rounded p-0.5 text-slate-400 hover:text-rose-600 disabled:opacity-50"><X className="h-3.5 w-3.5" /></button>}
                </div>
                <p className="mt-0.5 text-xs text-slate-500">{note.actorName} · {new Date(note.at).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</p>
              </li>
            );
          })}
        </ul>
      )}
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          const value = text.trim();
          if (!value) return;
          if (await notes.onAdd(value)) setText("");
        }}
        className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end"
      >
        <textarea value={text} onChange={(event) => setText(event.target.value)} maxLength={500} rows={2} aria-label="내부 메모" placeholder="예: 업체에 전화함 — 목요일 오후 방문 예정. 열쇠는 행정실에." className="block w-full flex-1 px-3 py-2 text-sm" />
        <button disabled={notes.busy || !text.trim()} className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 hover:border-slate-400 disabled:opacity-50">{notes.busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}메모 남기기</button>
      </form>
    </section>
  );
}

/** 고친 뒤 사진 최대 장수 (서버 MAX_RESOLUTION_PHOTOS 와 같다) */
export const MAX_RESOLUTION_PHOTOS = 3;

/** 조치 예정일을 고르면 아직 앞 단계인 상태를 "조치 예정" 으로 옮겨 준다. */
const BEFORE_SCHEDULED = new Set(["pending", "reviewing", "assigned"]);

/** 문구를 입력칸에 넣는다. 이미 쓴 내용이 있으면 줄을 바꿔 뒤에 붙인다. */
function insertTemplate(field: HTMLTextAreaElement | null, text: string) {
  if (!field) return;
  const current = field.value.trimEnd();
  field.value = (current ? `${current}\n${text}` : text).slice(0, field.maxLength > 0 ? field.maxLength : undefined);
  field.focus();
}

function TemplatePicker({ templates, kind, target }: { templates: ReplyTemplate[]; kind: ReplyTemplate["kind"]; target: () => HTMLTextAreaElement | null }) {
  const list = templates.filter((item) => item.kind === kind);
  if (list.length === 0) return null;
  return (
    <select
      value=""
      onChange={(event) => {
        const picked = list.find((item) => item.id === event.target.value);
        if (picked) insertTemplate(target(), picked.text);
      }}
      aria-label={kind === "note" ? "처리 메모에 자주 쓰는 문구 넣기" : "학생 답변에 자주 쓰는 문구 넣기"}
      className="mt-1.5 h-8 w-full max-w-xs px-2 text-xs font-normal text-slate-600"
    >
      <option value="">자주 쓰는 문구 넣기…</option>
      {list.map((item) => <option key={item.id} value={item.id}>{item.text.length > 40 ? `${item.text.slice(0, 40)}…` : item.text}</option>)}
    </select>
  );
}

/** 글자 두 개씩 묶음 — 띄어쓰기·문장부호를 빼고 비교한다(한국어 신고 문장 비교용). */
function bigrams(text: string) {
  const plain = text.toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const set = new Set<string>();
  for (let i = 0; i < plain.length - 1; i++) set.add(plain.slice(i, i + 2));
  return set;
}

/** 두 신고 글이 얼마나 겹치는지 (0~1) */
function overlap(a: Set<string>, b: Set<string>) {
  if (a.size === 0 || b.size === 0) return 0;
  let common = 0;
  for (const gram of a) if (b.has(gram)) common++;
  return common / Math.min(a.size, b.size);
}

const reportText = (item: StaffReport) => [item.title, reportPlace(item), item.description].filter(Boolean).join(" ");

/** 중복 신고 합치기 — 원래 신고를 고른다. 내용·장소가 비슷한 신고를 먼저 보여 준다. */
function MergePicker({ report, candidates, busy, onMerge, onCancel }: { report: StaffReport; candidates: StaffReport[]; busy: boolean; onMerge: (targetId: string) => void; onCancel: () => void }) {
  const [query, setQuery] = useState("");
  const [targetId, setTargetId] = useState("");
  const q = query.trim().toLocaleLowerCase();
  const mine = bigrams(reportText(report));
  const place = report.locationType || report.location;
  const list = candidates
    .filter((item) => item.id !== report.id && item.moderationStatus !== "held")
    .filter((item) => !q || [item.id, item.title, item.description, reportPlace(item), item.category].some((value) => value?.toLocaleLowerCase().includes(q)))
    .map((item) => {
      const similar = overlap(mine, bigrams(reportText(item)));
      return { item, similar, score: similar * 3 + ((item.locationType || item.location) === place ? 0.5 : 0) + (item.category === report.category ? 0.3 : 0) };
    })
    .sort((a, b) => b.score - a.score || b.item.createdAt.localeCompare(a.item.createdAt))
    .slice(0, 8);
  return (
    <div className="mt-3 space-y-3 rounded-xl border border-blue-200 bg-blue-50/60 p-4">
      <p className="text-xs leading-relaxed text-blue-900">같은 문제를 먼저 신고한 <strong>원래 신고</strong>를 고르세요. 이 신고는 목록에서 내려가고, 이 신고에 공감한 학생은 원래 신고의 공감에 더해집니다. 이 신고를 한 학생은 "내 신고"에서 원래 신고의 처리 상황을 이어서 봅니다. 관리자는 '삭제된 신고'에서 되살릴 수 있습니다.</p>
      <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="제목, 내용, 위치, 접수번호로 찾기" aria-label="원래 신고 찾기" className="h-9 w-full px-3 text-sm" />
      {list.length === 0 ? <p className="text-sm text-slate-500">고를 수 있는 신고가 없습니다.</p> : (
        <ul className="max-h-64 divide-y divide-blue-100 overflow-y-auto rounded-lg border border-blue-100 bg-white">
          {list.map(({ item, similar }) => (
            <li key={item.id}>
              <label className="flex cursor-pointer items-start gap-3 px-3 py-2.5 text-sm hover:bg-slate-50 has-[:checked]:bg-blue-50">
                <input type="radio" name="merge-target" value={item.id} checked={targetId === item.id} onChange={() => setTargetId(item.id)} className="mt-1 accent-blue-600" />
                <span className="min-w-0">
                  <span className="flex min-w-0 items-baseline gap-2">
                    <span className="truncate font-semibold text-slate-900">{item.title || "시설 문제 신고"}</span>
                    {similar >= 0.35 && <span className="shrink-0 text-xs font-bold text-blue-700">내용이 비슷해요</span>}
                  </span>
                  <span className="block truncate text-xs text-slate-500">{item.id} · {reportPlace(item)} · {item.category} · {STATUS_MAP[item.status].label}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={!targetId || busy} onClick={() => onMerge(targetId)} className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-3.5 py-2 text-sm font-bold text-white disabled:opacity-50"><Combine className="h-4 w-4" />원래 신고에 합치기</button>
        <button type="button" onClick={onCancel} className="rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700">취소</button>
      </div>
    </div>
  );
}

export function StaffReportDrawer(props: DrawerProps) {
  const { report, position, onPrev, onNext, onClose, role, canDelete, deleteHint, busy, error, notice } = props;
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const noteRef = useRef<HTMLTextAreaElement | null>(null);
  const replyRef = useRef<HTMLTextAreaElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const assigneeRef = useRef<HTMLInputElement | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [merging, setMerging] = useState(false);
  const [viewerOpen, setViewerOpen] = useState(false);
  const sla = computeSla(report);
  const held = report.moderationStatus === "held";
  const status = STATUS_MAP[report.status];
  const risk = report.riskLevel ? RISK_LEVEL_MAP[report.riskLevel] : null;
  const suspicious = report.reporter.blocked || report.reporter.deviceReportCount >= 5;
  const today = kstToday();
  const planLate = plannedOverdue(report.plannedDate, report.status, today);
  const afterPhotos = report.resolutionPhotos ?? [];
  const recurrence = report.recurrence;
  // 처리 입력칸은 이 값들이 바뀔 때만 새로 채운다. 사진·공감처럼 다른 값이 바뀌어도 쓰던 글이 지워지지 않게.
  const formKey = [report.id, report.status, report.assignee, report.plannedDate, report.resolutionNote, report.reporterReply].join("|");

  const pickScheduled = () => {
    const radios = formRef.current?.elements.namedItem("status");
    if (radios && "value" in radios && BEFORE_SCHEDULED.has(radios.value)) (radios as RadioNodeList).value = "scheduled";
  };

  // 다른 신고로 넘어가면 삭제 입력을 닫고 맨 위부터 보여 준다.
  useEffect(() => {
    setDeleting(false);
    setMerging(false);
    bodyRef.current?.scrollTo(0, 0);
  }, [report.id]);

  useEffect(() => { closeRef.current?.focus(); }, []);

  // 패널이 열려 있는 동안 뒤 페이지가 같이 스크롤되지 않게 한다.
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previous; };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || viewerOpen) return;
      if (deleting) setDeleting(false);
      else if (merging) setMerging(false);
      else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, deleting, merging, viewerOpen]);

  const navButton = "rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-30 disabled:hover:bg-transparent";

  return (
    <div className="fixed inset-0 z-[70] print:hidden">
      <div aria-hidden="true" className="absolute inset-0 bg-slate-900/30" onClick={onClose} />
      <section role="dialog" aria-modal="true" aria-labelledby="staff-report-title" className="absolute inset-y-0 right-0 flex w-full max-w-[600px] flex-col bg-white shadow-2xl">
        <header className="border-b border-slate-200 px-5 pb-4 pt-3 sm:px-6">
          <div className="flex items-center gap-1">
            <span className="font-mono text-xs text-slate-400">{report.id}</span>
            <span className="flex-1" />
            {position && <span className="mr-1 text-xs tabular-nums text-slate-500">{position.index + 1} / {position.total}</span>}
            <button type="button" onClick={onPrev} disabled={!onPrev} aria-label="이전 신고" className={navButton}><ChevronUp className="h-5 w-5" /></button>
            <button type="button" onClick={onNext} disabled={!onNext} aria-label="다음 신고" className={navButton}><ChevronDown className="h-5 w-5" /></button>
            <button ref={closeRef} type="button" onClick={onClose} aria-label="닫기" className={`${navButton} -mr-2`}><X className="h-5 w-5" /></button>
          </div>
          <h2 id="staff-report-title" className="mt-1 font-display text-[22px] leading-snug text-slate-900">{report.title || "시설 문제 신고"}</h2>
          <p className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            <span className={`inline-flex items-center gap-1.5 font-semibold ${held ? "text-amber-700" : status.textColor}`}><span className={`h-2 w-2 rounded-full ${held ? "bg-amber-400" : status.dotClass}`} />{held ? "공개 전 검토 대기" : status.label}</span>
            <span className={`font-semibold ${risk ? risk.textColor : "text-slate-400"}`}>위험도 {report.riskLevel ?? "분석 대기"}</span>
            {!held && <span className={`inline-flex items-center gap-1 ${slaTone(sla)}`}><Clock className="h-3.5 w-3.5" />{slaLabel(sla)}</span>}
          </p>
        </header>

        <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto">
          {held && (
            <div className="mx-5 mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4 sm:mx-6">
              <p className="flex items-center gap-2 font-bold text-amber-900"><ShieldAlert className="h-4 w-4" />공개 보류 · 운영진 검토가 필요해요</p>
              <p className="mt-1 text-sm text-amber-800">{report.moderationReason || "자동 안전성 검사에서 검토 대상으로 분류했습니다."}</p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button type="button" disabled={busy} onClick={() => props.onModerate("approve")} className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-50"><Check className="h-4 w-4" /> 승인하고 공개</button>
                <button type="button" disabled={busy || !canDelete} title={canDelete ? undefined : deleteHint} onClick={() => props.onModerate("reject")} className="inline-flex items-center gap-1.5 rounded-xl border border-rose-200 bg-white px-3.5 py-2 text-sm font-bold text-rose-700 disabled:opacity-50"><Trash2 className="h-4 w-4" /> 삭제</button>
                {!canDelete && <span className="text-xs text-amber-800">{deleteHint}</span>}
              </div>
            </div>
          )}

          {recurrence && (
            <div className="mx-5 mt-4 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm sm:mx-6">
              <p className="flex items-center gap-2 font-bold text-rose-900"><Repeat className="h-4 w-4" />다시 고장 난 곳일 수 있어요</p>
              <p className="mt-1 leading-relaxed text-rose-800">
                같은 곳의 같은 문제를 {new Date(recurrence.completedAt).toLocaleDateString("ko-KR")}에 처리 완료했는데, {recurrence.days === 0 ? "같은 날" : `${recurrence.days}일 만에`} 다시 신고됐어요. 지난번 조치가 충분했는지 확인해 보세요.
              </p>
              <button type="button" onClick={() => props.onOpenReport(recurrence.id)} className="mt-2 max-w-full truncate text-left font-bold text-rose-800 underline underline-offset-2">지난 신고 보기 · {recurrence.title}</button>
            </div>
          )}

          <div className="space-y-5 px-5 py-5 sm:px-6">
            <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
              <dt className="text-slate-500">장소</dt><dd className="break-keep font-semibold text-slate-900">{reportPlace(report) || "직접 확인 필요"}</dd>
              <dt className="text-slate-500">분류</dt><dd className="font-semibold text-slate-900">{report.category}</dd>
              <dt className="text-slate-500">위험도</dt>
              <dd className="text-slate-900">
                {report.riskLevel ? <><strong className={risk?.textColor}>{report.riskLevel}</strong>{report.riskScore != null && <span className="text-slate-500"> · {report.riskScore}점</span>}{report.riskAnalysis?.reason && <span className="text-slate-600"> · {report.riskAnalysis.reason}</span>}</> : <span className="text-slate-500">분석 대기</span>}
              </dd>
              <dt className="text-slate-500">접수</dt><dd className="text-slate-900">{new Date(report.createdAt).toLocaleString("ko-KR")}</dd>
              {!held && <><dt className="text-slate-500">처리 기한</dt><dd className="text-slate-900">{shortDate(sla.dueAt)} <span className={slaTone(sla)}>· {slaLabel(sla)}</span></dd></>}
              <dt className="text-slate-500">담당자</dt><dd className={report.assignee ? "font-semibold text-slate-900" : "text-slate-400"}>{report.assignee || "미지정"}</dd>
              <dt className="text-slate-500">공개 범위</dt>
              <dd className="text-slate-900">
                {report.visibility === "private"
                  ? <span className="inline-flex items-center gap-1 font-semibold"><EyeOff className="h-3.5 w-3.5 text-slate-500" />학교만 보기 <span className="font-normal text-slate-500">· 신고한 학생과 운영진·교사만</span></span>
                  : <>공개 {!held && <button type="button" disabled={busy} onClick={props.onMakePrivate} className="ml-1.5 text-xs font-semibold text-slate-600 underline underline-offset-2 hover:text-slate-900 disabled:opacity-50">학교만 보기로 바꾸기</button>}</>}
              </dd>
              {report.source === "inspection" && <><dt className="text-slate-500">들어온 곳</dt><dd className="font-semibold text-teal-800">정기 점검에서 등록</dd></>}
              {report.plannedDate && <><dt className="text-slate-500">조치 예정일</dt><dd className={planLate ? "font-semibold text-rose-600" : "font-semibold text-slate-900"}>{formatPlannedDate(report.plannedDate)}{planLate ? " · 지났어요" : ""}</dd></>}
              {(report.meTooCount ?? 0) > 0 && <><dt className="text-slate-500">나도 겪었어요</dt><dd className="inline-flex items-center gap-1 font-semibold text-rose-600"><HandHeart className="h-3.5 w-3.5" />{report.meTooCount}명</dd></>}
              {suspicious && <><dt className="text-slate-500">신고 기기</dt><dd className="font-semibold text-slate-900">{report.reporter.blocked ? "검토 대상 기기" : `같은 기기에서 ${report.reporter.deviceReportCount}건`}</dd></>}
            </dl>

            <div>
              <h3 className="text-xs font-semibold text-slate-500">신고 내용</h3>
              <p className="mt-1.5 whitespace-pre-wrap text-[15px] leading-relaxed text-slate-800">{report.description}</p>
              {report.noise && <p className="mt-2 inline-flex items-center gap-1.5 text-sm text-indigo-700" title="휴대폰으로 잰 추정치"><Volume2 className="h-4 w-4" />{formatNoise(report.noise)}</p>}
            </div>

            {(report.photos?.length ?? 0) > 0 && <PhotoGallery photos={report.photos ?? []} title={held ? "검토 대기 첨부 사진" : undefined} onViewerChange={setViewerOpen} />}

            {(report.followups?.length ?? 0) > 0 && (
              <div className="space-y-3 border-l-2 border-indigo-300 pl-4">
                <p className="flex flex-wrap items-center gap-1.5 text-xs font-bold text-indigo-800"><MessageSquarePlus className="h-3.5 w-3.5" />학생이 덧붙인 설명 {report.followups!.length}건 <span className="font-normal text-slate-500">· 신고한 학생과 운영진·교사만 봐요</span></p>
                {report.followups!.map((followup) => (
                  <div key={followup.id} className="text-sm">
                    <p className="text-xs text-slate-500">{new Date(followup.at).toLocaleString("ko-KR")}{followup.held ? ` · 안전성 확인 필요 (${followup.heldReason || "자동 검사"})` : ""}</p>
                    <p className="mt-0.5 whitespace-pre-wrap leading-relaxed text-slate-800">{followup.text}</p>
                    {followup.photos.length > 0 && <div className="mt-2"><PhotoGallery photos={followup.photos} title="추가 설명 사진" onViewerChange={setViewerOpen} /></div>}
                  </div>
                ))}
              </div>
            )}

            {(report.feedback || (report.verification && report.verification.fixed + report.verification.notFixed > 0)) && (
              <div className="rounded-xl border border-slate-200 px-4 py-3 text-sm">
                <h3 className="text-xs font-semibold text-slate-500">학생 반응</h3>
                {report.feedback && <p className={`mt-1 font-semibold ${report.feedback.resolved ? "text-emerald-700" : "text-amber-700"}`}>{report.feedback.resolved ? "신고자: 해결됐어요" : "신고자: 아직 해결 안 됐어요"}</p>}
                {report.feedback?.comment && <p className="mt-0.5 text-slate-700">“{report.feedback.comment}”</p>}
                {report.verification && report.verification.fixed + report.verification.notFixed > 0 && <p className="mt-1 text-slate-600">공감했던 학생 확인 — 고쳐졌어요 {report.verification.fixed} · 아직 그대로 {report.verification.notFixed}</p>}
              </div>
            )}
            {props.facility}
          </div>

          <form ref={formRef} key={formKey} onSubmit={props.onSave} className="space-y-4 border-t border-slate-200 bg-slate-50 px-5 py-5 sm:px-6">
            <h3 className="text-[15px] font-bold text-slate-900">처리하기</h3>
            <fieldset>
              <legend className="text-xs font-semibold text-slate-600">처리 상태</legend>
              <div className="mt-1.5 grid grid-cols-3 gap-1.5 sm:grid-cols-6">
                {Object.entries(STATUS_MAP).map(([key, value]) => (
                  <label key={key} className="flex cursor-pointer items-center justify-center rounded-lg border border-slate-300 bg-white px-1 py-2 text-center text-[13px] font-semibold text-slate-600 hover:border-slate-400 has-[:checked]:border-blue-600 has-[:checked]:bg-blue-600 has-[:checked]:text-white has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-blue-300">
                    <input type="radio" name="status" value={key} defaultChecked={report.status === key} className="sr-only" />
                    {value.label}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_11rem]">
              <div>
                <label className="block text-xs font-semibold text-slate-600">담당자
                  <input ref={assigneeRef} name="assignee" list={props.assigneeListId} autoComplete="off" defaultValue={report.assignee || ""} maxLength={100} className="mt-1.5 block h-10 w-full px-3 text-sm" placeholder="담당 부서 또는 담당자 (학생에게도 보여요)" />
                </label>
                {props.myName && (
                  <button type="button" onClick={() => { if (assigneeRef.current) { assigneeRef.current.value = props.myName ?? ""; assigneeRef.current.focus(); } }} className="mt-1.5 inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:underline">
                    <UserCheck className="h-3.5 w-3.5" />나에게 맡기기
                  </button>
                )}
              </div>
              <label className="block text-xs font-semibold text-slate-600">조치 예정일 <span className="font-normal text-slate-400">(선택)</span>
                <input
                  type="date"
                  name="plannedDate"
                  defaultValue={report.plannedDate || ""}
                  min={report.plannedDate && report.plannedDate < today ? report.plannedDate : today}
                  onChange={(event) => { if (event.target.value) pickScheduled(); }}
                  className="mt-1.5 block h-10 w-full px-3 text-sm"
                />
              </label>
            </div>
            <p className="-mt-2 text-xs leading-relaxed text-slate-500">계정 이름으로 담당자를 정하면 그 사람이 담당 알림을 받아요. 조치 예정일은 학생 화면에 "n월 n일쯤 고칠 예정"으로 보이고, 날짜를 고를 때 아직 앞 단계면 상태도 '조치 예정'으로 바뀌어요.</p>
            <div>
              <label className="block text-xs font-semibold text-slate-600">처리 메모 <span className="font-normal text-slate-400">— 공개, 신고 상세의 "처리 결과"</span>
                <textarea ref={noteRef} name="resolutionNote" defaultValue={report.resolutionNote || ""} maxLength={1000} rows={3} className="mt-1.5 block w-full px-3 py-2 text-sm" placeholder="확인 및 조치 내용을 입력하세요" />
              </label>
              <TemplatePicker templates={props.templates} kind="note" target={() => noteRef.current} />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600">신고한 학생에게 답변 <span className="font-normal text-slate-400">— 그 학생에게만 보여요</span>
                <textarea ref={replyRef} name="reporterReply" defaultValue={report.reporterReply || ""} maxLength={1000} rows={3} className="mt-1.5 block w-full px-3 py-2 text-sm" placeholder="예: 알려줘서 고마워요. 이번 주 금요일에 교체할 예정이에요." />
              </label>
              <TemplatePicker templates={props.templates} kind="reply" target={() => replyRef.current} />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button disabled={busy} className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-60"><Save className="h-4 w-4" />{busy ? "저장 중…" : "처리 내용 저장"}</button>
              {!held && <button type="button" onClick={props.onPrint} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-700 hover:border-slate-400"><Printer className="h-4 w-4 text-slate-500" />작업 요청서</button>}
            </div>
          </form>

          {!held && (
            <section aria-label="고친 뒤 사진" className="border-t border-slate-200 bg-slate-50 px-5 py-4 sm:px-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-slate-600">고친 뒤 사진 <span className="font-normal text-slate-400">{afterPhotos.length}/{MAX_RESOLUTION_PHOTOS} · 학생 화면에 고치기 전 사진과 나란히 보여요</span></h3>
                {afterPhotos.length < MAX_RESOLUTION_PHOTOS && (
                  <button type="button" disabled={props.photoBusy} onClick={() => photoInputRef.current?.click()} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-700 hover:border-slate-400 disabled:opacity-50">
                    {props.photoBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ImagePlus className="h-3.5 w-3.5" />}{props.photoBusy ? "올리는 중…" : "사진 올리기"}
                  </button>
                )}
                <input
                  ref={photoInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  aria-label="고친 뒤 사진 고르기"
                  onChange={(event) => {
                    const files = [...(event.target.files ?? [])].slice(0, MAX_RESOLUTION_PHOTOS - afterPhotos.length);
                    event.target.value = "";
                    if (files.length) props.onUploadPhotos(files);
                  }}
                />
              </div>
              {afterPhotos.length > 0 ? (
                <ul className="mt-2.5 grid grid-cols-3 gap-2">
                  {afterPhotos.map((photo, index) => (
                    <li key={photo.url} className="relative overflow-hidden rounded-lg border border-slate-200 bg-white">
                      <img src={photo.url} alt={`고친 뒤 사진 ${index + 1}`} loading="lazy" className="aspect-[4/3] w-full object-cover" />
                      <button type="button" disabled={props.photoBusy} onClick={() => props.onDeletePhoto(photo.url)} aria-label={`고친 뒤 사진 ${index + 1} 지우기`} className="absolute right-1 top-1 rounded-md bg-white/90 p-1 text-slate-600 shadow-sm hover:text-rose-600 disabled:opacity-50"><X className="h-3.5 w-3.5" /></button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1.5 text-xs leading-relaxed text-slate-500">수리를 마치면 같은 자리를 찍어 올려 주세요. 사람 얼굴이나 이름표가 나오지 않게 찍어 주세요.</p>
              )}
            </section>
          )}

          <StaffNotes report={report} notes={props.notes} />

          {role === "staff" && (
            <div className="border-t border-slate-200 px-5 py-4 sm:px-6">
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" disabled={busy || !canDelete} title={canDelete ? undefined : deleteHint} onClick={() => { setMerging((open) => !open); setDeleting(false); }} aria-expanded={merging} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-700 hover:border-blue-200 hover:text-blue-700 disabled:opacity-50"><Combine className="h-4 w-4" />중복 신고 합치기</button>
                <button type="button" disabled={busy || !canDelete} title={canDelete ? undefined : deleteHint} onClick={props.onSpam} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-600 hover:border-rose-200 hover:text-rose-700 disabled:opacity-50"><Ban className="h-4 w-4" />장난 신고로 처리</button>
                <button type="button" disabled={busy || !canDelete} title={canDelete ? undefined : deleteHint} onClick={() => { setDeleting((open) => !open); setMerging(false); }} aria-expanded={deleting} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-sm font-semibold text-rose-600 hover:border-rose-200 disabled:opacity-50"><Trash2 className="h-4 w-4" />삭제</button>
                {!canDelete && <span className="text-xs text-slate-500">{deleteHint}</span>}
              </div>
              {merging && <MergePicker report={report} candidates={props.mergeCandidates} busy={busy} onMerge={props.onMerge} onCancel={() => setMerging(false)} />}
              {deleting && (
                <form onSubmit={props.onDelete} className="mt-3 space-y-2 rounded-xl border border-rose-200 bg-rose-50 p-4">
                  <label className="block text-xs font-semibold text-rose-900">삭제 사유 (필수 — 처리 이력과 운영 기록에 남습니다)
                    <textarea name="reason" required minLength={2} maxLength={300} rows={2} autoFocus placeholder="예: 같은 내용 중복 신고 (REP-…와 같음)" className="mt-1 block w-full px-3 py-2 text-sm" />
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <button disabled={busy} className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-2 text-sm font-bold text-white disabled:opacity-60"><Trash2 className="h-4 w-4" />삭제하기</button>
                    <button type="button" onClick={() => setDeleting(false)} className="rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700">취소</button>
                  </div>
                  <p className="text-xs text-slate-600">공개 목록에서 내려가고, 관리자는 '삭제된 신고'에서 되살릴 수 있습니다. 사진은 30일 동안 보관됩니다.</p>
                </form>
              )}
            </div>
          )}

          <section className="border-t border-slate-200 px-5 py-5 sm:px-6">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-slate-500"><History className="h-3.5 w-3.5" />처리 이력 {report.history.length}건</h3>
            {report.history.length === 0 ? <p className="mt-2 text-sm text-slate-400">아직 바뀐 내용이 없어요.</p> : (
              <ol className="mt-3 space-y-2.5 border-l border-slate-200 pl-4">
                {[...report.history].reverse().map((entry, index) => (
                  <li key={`${entry.at}-${index}`} className="relative text-sm">
                    <span aria-hidden="true" className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full bg-slate-300" />
                    <p className="text-slate-800">{describeHistory(entry)}</p>
                    <p className="text-xs text-slate-500">{new Date(entry.at).toLocaleString("ko-KR")} · {actorLabel(entry)}</p>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>

        {/* 저장·삭제 결과는 스크롤 위치와 상관없이 패널 아래에 보여 준다. */}
        {(error || notice) && (
          <p role={error ? "alert" : "status"} className={`border-t px-5 py-3 text-sm sm:px-6 ${error ? "border-rose-200 bg-rose-50 text-rose-700" : "border-emerald-200 bg-emerald-50 text-emerald-800"}`}>{error || notice}</p>
        )}
      </section>
    </div>
  );
}
