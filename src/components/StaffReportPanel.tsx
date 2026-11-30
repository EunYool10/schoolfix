import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Ban, Check, ChevronDown, ChevronUp, Clock, HandHeart, History, MessageSquarePlus, Printer, Save, ShieldAlert, Trash2, Volume2, X } from "lucide-react";
import { RISK_LEVEL_MAP, STATUS_MAP, type ReportHistoryEntry, type StaffReport } from "../types";
import { computeSla, slaLabel, type SlaState } from "../utils/sla";
import { formatNoise } from "../utils/noise";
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

function describeHistory(entry: ReportHistoryEntry): string {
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

/** 목록 위 열 이름 (넓은 화면에서만) */
export function StaffReportListHeader() {
  return (
    <div className="hidden border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-xs font-semibold text-slate-500 md:grid md:grid-cols-[4.5rem_minmax(0,1fr)_6.5rem_7rem_9rem] md:gap-x-4">
      <span>위험도</span><span>신고</span><span>상태</span><span>처리 기한</span><span>담당자</span>
    </div>
  );
}

interface RowProps {
  report: StaffReport;
  fresh?: Freshness;
  selected: boolean;
  onOpen: () => void;
}

export function StaffReportRow({ report, fresh, selected, onOpen }: RowProps) {
  const sla = computeSla(report);
  const held = report.moderationStatus === "held";
  const status = STATUS_MAP[report.status];
  const risk = report.riskLevel ? RISK_LEVEL_MAP[report.riskLevel] : null;
  const riskText = <span className={`font-semibold ${risk ? risk.textColor : "text-slate-400"}`}>{report.riskLevel ?? "분석 대기"}</span>;
  const slaText = held ? <span className="text-amber-700">공개 전 검토</span> : <span className={slaTone(sla)}>{slaLabel(sla)}</span>;
  const followups = report.followups?.length ?? 0;
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        aria-current={selected ? "true" : undefined}
        className={`relative grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 px-4 py-3.5 text-left md:grid-cols-[4.5rem_minmax(0,1fr)_6.5rem_7rem_9rem] ${selected ? "bg-blue-50" : "hover:bg-slate-50"}`}
      >
        <span aria-hidden="true" className={`absolute inset-y-0 left-0 w-1 ${held ? "bg-amber-400" : report.riskLevel ? RISK_BAR[report.riskLevel] : "bg-slate-200"}`} />
        <span className="hidden text-sm md:block">{riskText}</span>
        <span className="min-w-0">
          <span className="flex min-w-0 items-center gap-2">
            {fresh === "new" && <span className="shrink-0 text-xs font-bold text-blue-700">새 신고</span>}
            {fresh === "followup" && <span className="shrink-0 text-xs font-bold text-indigo-700">새 추가 설명</span>}
            <span className="truncate text-[15px] font-bold text-slate-900">{report.title || "시설 문제 신고"}</span>
          </span>
          <span className="mt-0.5 flex min-w-0 items-center gap-x-2 text-[13px] text-slate-500">
            <span className="shrink-0 md:hidden">{riskText}</span>
            <span className="truncate">{reportPlace(report)} · {report.category}</span>
            {(report.meTooCount ?? 0) > 0 && <span className="inline-flex shrink-0 items-center gap-0.5 font-semibold text-rose-600" title="나도 겪었어요"><HandHeart className="h-3 w-3" />{report.meTooCount}</span>}
            {followups > 0 && <span className="inline-flex shrink-0 items-center gap-0.5 font-semibold text-indigo-700" title="학생이 덧붙인 설명"><MessageSquarePlus className="h-3 w-3" />{followups}</span>}
          </span>
          <span className="mt-0.5 flex gap-x-2 text-[13px] md:hidden">{slaText}<span className="truncate text-slate-500">{report.assignee ? `담당 ${report.assignee}` : "담당자 미지정"}</span></span>
        </span>
        <span className={`inline-flex items-center gap-1.5 justify-self-end text-sm font-semibold md:justify-self-start ${held ? "text-amber-700" : status.textColor}`}>
          <span className={`h-2 w-2 shrink-0 rounded-full ${held ? "bg-amber-400" : status.dotClass}`} />{held ? "검토 대기" : status.label}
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
}

export function StaffReportDrawer(props: DrawerProps) {
  const { report, position, onPrev, onNext, onClose, role, canDelete, deleteHint, busy, error, notice } = props;
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [viewerOpen, setViewerOpen] = useState(false);
  const sla = computeSla(report);
  const held = report.moderationStatus === "held";
  const status = STATUS_MAP[report.status];
  const risk = report.riskLevel ? RISK_LEVEL_MAP[report.riskLevel] : null;
  const suspicious = report.reporter.blocked || report.reporter.deviceReportCount >= 5;

  // 다른 신고로 넘어가면 삭제 입력을 닫고 맨 위부터 보여 준다.
  useEffect(() => {
    setDeleting(false);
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
      else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, deleting, viewerOpen]);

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
          </div>

          <form key={`${report.id}-${report.updatedAt}`} onSubmit={props.onSave} className="space-y-4 border-t border-slate-200 bg-slate-50 px-5 py-5 sm:px-6">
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
            <label className="block text-xs font-semibold text-slate-600">담당자
              <input name="assignee" defaultValue={report.assignee || ""} maxLength={100} className="mt-1.5 block h-10 w-full px-3 text-sm" placeholder="담당 부서 또는 담당자 (학생에게도 보여요)" />
            </label>
            <label className="block text-xs font-semibold text-slate-600">처리 메모 <span className="font-normal text-slate-400">— 공개, 신고 상세의 "처리 결과"</span>
              <textarea name="resolutionNote" defaultValue={report.resolutionNote || ""} maxLength={1000} rows={3} className="mt-1.5 block w-full px-3 py-2 text-sm" placeholder="확인 및 조치 내용을 입력하세요" />
            </label>
            <label className="block text-xs font-semibold text-slate-600">신고한 학생에게 답변 <span className="font-normal text-slate-400">— 그 학생에게만 보여요</span>
              <textarea name="reporterReply" defaultValue={report.reporterReply || ""} maxLength={1000} rows={3} className="mt-1.5 block w-full px-3 py-2 text-sm" placeholder="예: 알려줘서 고마워요. 이번 주 금요일에 교체할 예정이에요." />
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <button disabled={busy} className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-60"><Save className="h-4 w-4" />{busy ? "저장 중…" : "처리 내용 저장"}</button>
              {!held && <button type="button" onClick={props.onPrint} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-700 hover:border-slate-400"><Printer className="h-4 w-4 text-slate-500" />작업 요청서</button>}
            </div>
          </form>

          {role === "staff" && (
            <div className="border-t border-slate-200 px-5 py-4 sm:px-6">
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" disabled={busy || !canDelete} title={canDelete ? undefined : deleteHint} onClick={props.onSpam} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-sm font-semibold text-slate-600 hover:border-rose-200 hover:text-rose-700 disabled:opacity-50"><Ban className="h-4 w-4" />장난 신고로 처리</button>
                <button type="button" disabled={busy || !canDelete} title={canDelete ? undefined : deleteHint} onClick={() => setDeleting((open) => !open)} aria-expanded={deleting} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-2 text-sm font-semibold text-rose-600 hover:border-rose-200 disabled:opacity-50"><Trash2 className="h-4 w-4" />삭제</button>
                {!canDelete && <span className="text-xs text-slate-500">{deleteHint}</span>}
              </div>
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
