import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ArrowLeft, ImagePlus, Loader2, Plus, Printer, Search, Trash2, X } from "lucide-react";
import { ISSUE_CATEGORIES, STATUS_MAP, type StaffReport } from "../../types";
import { costSummary, formatWon, repairTimeline, WORK_ORDER_LIMITS, WORK_ORDER_STATUSES, WORK_ORDER_STATUS_LABEL, type WorkOrderHistory, type WorkOrderStatus } from "../../utils/maintenance";
import { spotIndex, spotLabel } from "../../utils/facilityMap";
import { formatPlannedDate, kstToday } from "../../utils/plannedDate";
import { preparePhoto } from "../../utils/imageCompress";
import { buildRepairOrderHtml } from "../../utils/workOrder";
import { openPrintWindow } from "../../utils/printWindow";
import { StatTile } from "../StatsCharts";
import { PanelState } from "../PanelState";
import { reportPlace } from "../StaffReportPanel";
import { errorText, requestJson, type ClientWorkOrder, type FacilityData } from "./facilityData";

/** 신고 상세에서 "수리 작업 만들기" 를 눌렀을 때 채워 둘 값 */
export interface WorkOrderDraft {
  title: string;
  place: string;
  category: string | null;
  mapSpotId: string | null;
  reportIds: string[];
}

interface Props {
  schoolId: string;
  schoolName: string;
  data: FacilityData;
  reports: StaffReport[];
  /** 수리 작업 지우기 — 운영진 개인 계정만 */
  canDelete: boolean;
  assigneeListId: string;
  prefill: WorkOrderDraft | null;
  onPrefillUsed: () => void;
  /** 신고 상세에서 고른 수리 작업 */
  openOrderId: string | null;
  onOrderOpened: () => void;
  onSaved: (order: ClientWorkOrder) => void;
  onDeleted: (id: string) => void;
  /** 이어진 신고를 처리 완료로 바꿨을 때 — 신고 목록을 새로 받는다 */
  onReportsChanged: () => void;
  onOpenReport: (id: string) => void;
}

type Filter = "active" | "done" | "cancelled" | "all";
const FILTERS: Array<{ key: Filter; label: string }> = [
  { key: "active", label: "진행 중" },
  { key: "done", label: "완료" },
  { key: "cancelled", label: "취소" },
  { key: "all", label: "전체" },
];
const isActive = (status: WorkOrderStatus) => status !== "done" && status !== "cancelled";
const STATUS_TONE: Record<WorkOrderStatus, string> = {
  requested: "text-amber-700",
  scheduled: "text-blue-700",
  in_progress: "text-blue-700",
  done: "text-emerald-700",
  cancelled: "text-slate-400",
};
const HISTORY_LABEL: Record<WorkOrderHistory["action"], string> = { create: "만듦", status: "상태", assignee: "담당", schedule: "예정일", cost: "비용", photo: "사진", report: "신고", edit: "고침" };
const costInput = (value: number | null) => (value === null ? "" : value.toLocaleString("ko-KR"));
const dateText = (iso: string) => new Date(iso).toLocaleString("ko-KR", { year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

/**
 * 수리 작업 — 신고와 따로 관리한다. 신고 여러 건을 한 작업으로 묶고, 담당·업체·예정일·비용·수리 전후 사진을 남긴다.
 * 같은 곳의 지난 수리와 수리 뒤 다시 들어온 신고(재고장)를 함께 보여 준다.
 */
export function WorkOrdersPanel(props: Props) {
  const { schoolId, schoolName, data, reports, canDelete, prefill, onPrefillUsed, openOrderId, onOrderOpened, onSaved, onDeleted, onOpenReport } = props;
  const orders = data.workOrders;
  const [filter, setFilter] = useState<Filter>("active");
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState<WorkOrderDraft | null>(null);
  const [notice, setNotice] = useState("");
  const topRef = useRef<HTMLDivElement>(null);

  // 신고 상세에서 넘어왔으면 그 값으로 새 작업 폼을 연다 / 그 작업을 연다
  useEffect(() => {
    if (!prefill) return;
    setCreating(prefill); setSelectedId(null); setNotice("");
    onPrefillUsed();
  }, [prefill, onPrefillUsed]);
  useEffect(() => {
    if (!openOrderId) return;
    setSelectedId(openOrderId); setCreating(null); setNotice("");
    onOrderOpened();
  }, [openOrderId, onOrderOpened]);
  // 목록 ↔ 상세 ↔ 폼을 바꿀 때, 새 화면 위쪽이 화면 밖(고정 머리글 뒤)이면 위쪽이 보이게 올린다.
  const firstView = useRef(true);
  useEffect(() => {
    if (firstView.current) { firstView.current = false; return; }
    const top = topRef.current;
    if (top && top.getBoundingClientRect().top < 80) top.scrollIntoView({ block: "start" });
  }, [selectedId, creating]);

  const summary = useMemo(() => costSummary(orders), [orders]);
  const visible = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    return orders
      .filter((order) => filter === "all" || (filter === "active" ? isActive(order.status) : order.status === filter))
      .filter((order) => !q || [order.id, order.title, order.place, order.assignee, order.vendor, ...order.reportIds].some((value) => value?.toLocaleLowerCase().includes(q)))
      .sort((a, b) => Number(!isActive(a.status)) - Number(!isActive(b.status)) || (a.scheduledDate ?? "9999").localeCompare(b.scheduledDate ?? "9999") || b.createdAt.localeCompare(a.createdAt));
  }, [orders, filter, query]);
  const counts = useMemo(() => ({
    active: orders.filter((order) => isActive(order.status)).length,
    done: orders.filter((order) => order.status === "done").length,
    cancelled: orders.filter((order) => order.status === "cancelled").length,
    all: orders.length,
  }), [orders]);
  const selected = selectedId ? orders.find((order) => order.id === selectedId) ?? null : null;
  const today = kstToday();

  if (creating) {
    return (
      <div ref={topRef} className="scroll-mt-24 space-y-4">
        <button type="button" onClick={() => setCreating(null)} className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-600 hover:text-slate-900"><ArrowLeft className="h-4 w-4" />수리 작업 목록</button>
        <OrderForm {...props} initial={creating} onDone={(order) => { onSaved(order); setCreating(null); setSelectedId(order.id); setNotice(`수리 작업 ${order.id}을(를) 만들었습니다.`); }} onCancel={() => setCreating(null)} />
      </div>
    );
  }

  if (selected) {
    return (
      <div ref={topRef} className="scroll-mt-24 space-y-4">
        <button type="button" onClick={() => { setSelectedId(null); setNotice(""); }} className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-600 hover:text-slate-900"><ArrowLeft className="h-4 w-4" />수리 작업 목록</button>
        {notice && <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</p>}
        <OrderDetail {...props} order={selected} onDeletedLocal={(id) => { onDeleted(id); setSelectedId(null); setNotice(`수리 작업 ${id}을(를) 지웠습니다.`); }} />
      </div>
    );
  }

  const spots = spotIndex(data.map);
  return (
    <div ref={topRef} className="scroll-mt-24 space-y-4">
      {notice && <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</p>}
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <StatTile label="진행 중" value={`${counts.active}건`} hint={`${orders.filter((o) => isActive(o.status) && o.scheduledDate && o.scheduledDate < today).length}건은 예정일 지남`} />
        <StatTile label="예상 비용 합계" value={formatWon(summary.estimatedCount ? summary.estimatedTotal : null)} hint={`비용을 적은 작업 ${summary.estimatedCount}건 (취소 제외)`} />
        <StatTile label="실제 비용 합계" value={formatWon(summary.actualCount ? summary.actualTotal : null)} hint={`실제 비용을 적은 작업 ${summary.actualCount}건`} />
        <StatTile label="예상 대비 실제" value={summary.difference === null ? "-" : `${summary.difference > 0 ? "+" : summary.difference < 0 ? "−" : ""}${formatWon(Math.abs(summary.difference))}`} hint={summary.comparedCount ? `예상·실제를 모두 적은 완료 작업 ${summary.comparedCount}건` : "예상·실제를 모두 적은 완료 작업이 없습니다"} />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="수리 작업 분류" className="-mx-1 flex gap-5 overflow-x-auto border-b border-slate-200 px-1">
          {FILTERS.map((item) => (
            <button key={item.key} type="button" onClick={() => setFilter(item.key)} aria-pressed={filter === item.key} className={`-mb-px flex shrink-0 items-center gap-1.5 border-b-[3px] pb-2 pt-1 text-[15px] ${filter === item.key ? "border-blue-600 font-bold text-slate-900" : "border-transparent font-medium text-slate-500 hover:text-slate-800"}`}>{item.label}<span className="text-sm tabular-nums text-slate-400">{counts[item.key]}</span></button>
          ))}
        </nav>
        <button type="button" onClick={() => { setCreating({ title: "", place: "", category: null, mapSpotId: null, reportIds: [] }); setNotice(""); }} className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-blue-600 px-4 text-sm font-bold text-white hover:bg-blue-700"><Plus className="h-4 w-4" />새 수리 작업</button>
      </div>
      <label className="relative block">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="작업 번호, 이름, 장소, 담당, 업체, 접수번호로 찾기" aria-label="수리 작업 검색" className="h-10 w-full pl-9 pr-3 text-sm" />
      </label>

      {orders.length === 0 ? (
        <PanelState kind="empty" title="아직 수리 작업이 없습니다.">신고를 열어 '수리 작업 만들기'를 누르거나, 위의 '새 수리 작업'으로 만듭니다. 여러 신고를 한 작업으로 묶을 수 있습니다.</PanelState>
      ) : visible.length === 0 ? (
        <PanelState kind="empty">조건에 맞는 수리 작업이 없습니다.</PanelState>
      ) : (
        <ul className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white">
          {visible.map((order) => {
            const late = isActive(order.status) && order.scheduledDate && order.scheduledDate < today;
            const spot = order.mapSpotId ? spots.get(order.mapSpotId) : null;
            return (
              <li key={order.id}>
                <button type="button" onClick={() => { setSelectedId(order.id); setNotice(""); }} className="grid w-full grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 px-4 py-3 text-left hover:bg-slate-50 md:grid-cols-[minmax(0,1fr)_7rem_7rem_8rem]">
                  <span className="min-w-0">
                    <span className="block truncate text-[15px] font-semibold text-slate-900">{order.title}</span>
                    <span className="block truncate text-xs text-slate-500">{order.id} · {spot ? spotLabel(spot) : order.place || "장소 미정"}{order.reportIds.length ? ` · 신고 ${order.reportIds.length}건` : ""}</span>
                  </span>
                  <span className={`text-sm font-semibold md:self-center ${STATUS_TONE[order.status]}`}>{WORK_ORDER_STATUS_LABEL[order.status]}</span>
                  <span className="text-xs text-slate-500 md:self-center">{order.assignee || order.vendor || "담당 미정"}</span>
                  <span className={`text-xs md:self-center md:text-right ${late ? "font-bold text-rose-600" : "text-slate-500"}`}>{order.status === "done" && order.completedAt ? `${new Date(order.completedAt).toLocaleDateString("ko-KR")} 완료` : order.scheduledDate ? `${formatPlannedDate(order.scheduledDate)}${late ? " (지남)" : ""}` : "예정일 미정"}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 만들기 · 고치기 폼
// ---------------------------------------------------------------------------

function OrderForm(props: Props & { initial: WorkOrderDraft | ClientWorkOrder; onDone: (order: ClientWorkOrder) => void; onCancel?: () => void }) {
  const { schoolId, data, reports, assigneeListId, initial, onDone, onCancel, onReportsChanged } = props;
  const existing = "id" in initial ? initial : null;
  const [reportIds, setReportIds] = useState<string[]>(initial.reportIds);
  const [status, setStatus] = useState<WorkOrderStatus>(existing?.status ?? "requested");
  const [completeReports, setCompleteReports] = useState(true);
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const spots = useMemo(() => [...spotIndex(data.map).values()], [data.map]);
  const byId = useMemo(() => new Map(reports.map((report) => [report.id, report])), [reports]);
  const candidates = useMemo(() => reports
    .filter((report) => !reportIds.includes(report.id) && report.moderationStatus !== "held")
    .sort((a, b) => Number(a.status === "completed") - Number(b.status === "completed") || b.createdAt.localeCompare(a.createdAt))
    .slice(0, 300), [reports, reportIds]);
  const openLinked = reportIds.map((id) => byId.get(id)).filter((report) => report && report.status !== "completed" && report.moderationStatus !== "held");

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const body: Record<string, unknown> = {
      title: form.get("title"),
      description: form.get("description"),
      category: form.get("category") || null,
      place: form.get("place"),
      mapSpotId: form.get("mapSpotId") || null,
      reportIds,
      assignee: form.get("assignee"),
      vendor: form.get("vendor"),
      status,
      scheduledDate: form.get("scheduledDate") || null,
      estimatedCost: form.get("estimatedCost"),
      actualCost: form.get("actualCost"),
    };
    if (existing) {
      body.baseUpdatedAt = existing.updatedAt;
      if (status === "done" && completeReports && openLinked.length) body.completeReports = true;
    }
    setBusy(true); setError("");
    try {
      const url = existing ? `/api/staff/work-orders/${encodeURIComponent(existing.id)}?schoolId=${encodeURIComponent(schoolId)}` : `/api/staff/work-orders?schoolId=${encodeURIComponent(schoolId)}`;
      const json = await requestJson<{ data: ClientWorkOrder; completedReports?: string[] }>(url, { method: existing ? "PATCH" : "POST", body: JSON.stringify(body) }, "수리 작업을 저장하지 못했습니다.");
      if (json.completedReports?.length || reportIds.length) onReportsChanged();
      onDone(json.data);
    } catch (err) { setError(errorText(err, "수리 작업을 저장하지 못했습니다.")); }
    finally { setBusy(false); }
  };

  const field = "mt-1 block w-full px-3 py-2 text-sm";
  const label = "block text-xs font-semibold text-slate-700";
  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <h2 className="text-lg text-slate-900">{existing ? "수리 작업 고치기" : "새 수리 작업"}</h2>
      {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className={`${label} sm:col-span-2`}>작업 이름 <span className="text-rose-600">*</span><input name="title" required minLength={2} maxLength={WORK_ORDER_LIMITS.title} defaultValue={initial.title} placeholder="예: 2층 남자 화장실 세면대 배관 교체" className={field} /></label>
        <label className={`${label} sm:col-span-2`}>작업 내용<textarea name="description" maxLength={WORK_ORDER_LIMITS.description} defaultValue={existing?.description ?? ""} rows={3} placeholder="무엇을 어떻게 고칠지, 필요한 자재" className={field} /></label>
        <label className={label}>장소<input name="place" maxLength={WORK_ORDER_LIMITS.place} defaultValue={initial.place} placeholder="예: 본관 2층 남자 화장실" className={field} /></label>
        <label className={label}>학교 지도 위치<select name="mapSpotId" defaultValue={initial.mapSpotId ?? ""} className={field}><option value="">정하지 않음</option>{spots.map((place) => <option key={place.spot.id} value={place.spot.id}>{spotLabel(place)}</option>)}</select>{spots.length === 0 && <span className="mt-1 block font-normal text-slate-500">학교 지도에 위치를 찍으면 고를 수 있습니다.</span>}</label>
        <label className={label}>문제 종류<select name="category" defaultValue={initial.category ?? ""} className={field}><option value="">정하지 않음</option>{ISSUE_CATEGORIES.map((category) => <option key={category} value={category}>{category}</option>)}</select></label>
        <label className={label}>상태<select value={status} onChange={(event) => setStatus(event.target.value as WorkOrderStatus)} className={field}>{WORK_ORDER_STATUSES.map((key) => <option key={key} value={key}>{WORK_ORDER_STATUS_LABEL[key]}</option>)}</select></label>
        <label className={label}>담당 (교직원)<input name="assignee" list={assigneeListId} autoComplete="off" maxLength={WORK_ORDER_LIMITS.person} defaultValue={existing?.assignee ?? ""} className={field} /></label>
        <label className={label}>수리 업체<input name="vendor" maxLength={WORK_ORDER_LIMITS.person} defaultValue={existing?.vendor ?? ""} className={field} /></label>
        <label className={label}>수리 예정일<input name="scheduledDate" type="date" defaultValue={existing?.scheduledDate ?? ""} className={field} /></label>
        <div className="grid grid-cols-2 gap-2">
          <label className={label}>예상 비용 (원)<input name="estimatedCost" inputMode="numeric" defaultValue={costInput(existing?.estimatedCost ?? null)} placeholder="예: 120,000" className={field} /></label>
          <label className={label}>실제 비용 (원)<input name="actualCost" inputMode="numeric" defaultValue={costInput(existing?.actualCost ?? null)} placeholder="끝난 뒤 적기" className={field} /></label>
        </div>
      </div>

      <fieldset className="space-y-2 rounded-xl border border-slate-200 p-3">
        <legend className="px-1 text-xs font-semibold text-slate-700">이어진 신고 ({reportIds.length}/{WORK_ORDER_LIMITS.reports})</legend>
        {reportIds.length === 0 ? <p className="text-xs text-slate-500">이은 신고가 없습니다.</p> : (
          <ul className="divide-y divide-slate-100">
            {reportIds.map((id) => {
              const report = byId.get(id);
              return (
                <li key={id} className="flex items-center gap-2 py-1.5 text-sm">
                  <span className="shrink-0 font-mono text-xs text-slate-500">{id}</span>
                  <span className="min-w-0 flex-1 truncate">{report?.title ?? "목록에 없는 신고"}</span>
                  <span className="shrink-0 text-xs text-slate-500">{report ? STATUS_MAP[report.status]?.label ?? report.status : ""}</span>
                  <button type="button" onClick={() => setReportIds((current) => current.filter((item) => item !== id))} aria-label={`${id} 연결 빼기`} className="rounded p-1 text-slate-400 hover:text-rose-600"><X className="h-4 w-4" /></button>
                </li>
              );
            })}
          </ul>
        )}
        {reportIds.length < WORK_ORDER_LIMITS.reports && candidates.length > 0 && (
          <div className="flex gap-2">
            <select value={pick} onChange={(event) => setPick(event.target.value)} aria-label="이을 신고" className="h-9 min-w-0 flex-1 px-2 text-sm">
              <option value="">이을 신고 고르기</option>
              {candidates.map((report) => <option key={report.id} value={report.id}>{report.id} · {report.status === "completed" ? "[완료] " : ""}{report.title} · {reportPlace(report)}</option>)}
            </select>
            <button type="button" disabled={!pick} onClick={() => { setReportIds((current) => [...current, pick]); setPick(""); }} className="h-9 shrink-0 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-700 disabled:opacity-50">잇기</button>
          </div>
        )}
        {existing && status === "done" && existing.status !== "done" && openLinked.length > 0 && (
          <label className="flex items-start gap-2 rounded-lg bg-blue-50 px-3 py-2 text-sm text-blue-900">
            <input type="checkbox" checked={completeReports} onChange={(event) => setCompleteReports(event.target.checked)} className="mt-0.5 h-4 w-4 accent-blue-600" />
            <span>처리 중인 이어진 신고 {openLinked.length}건도 처리 완료로 바꾸고, 신고한 학생에게 알립니다.</span>
          </label>
        )}
      </fieldset>

      <div className="flex flex-wrap gap-2">
        <button disabled={busy} className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-blue-600 px-5 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-60">{busy && <Loader2 className="h-4 w-4 animate-spin" />}{existing ? "저장" : "만들기"}</button>
        {onCancel && <button type="button" onClick={onCancel} className="h-10 rounded-xl px-4 text-sm font-semibold text-slate-600 hover:text-slate-900">취소</button>}
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// 상세 — 정보 · 사진 · 수리 이력 · 재고장 · 기록
// ---------------------------------------------------------------------------

function OrderDetail(props: Props & { order: ClientWorkOrder; onDeletedLocal: (id: string) => void }) {
  const { schoolId, schoolName, data, reports, canDelete, order, onSaved, onOpenReport, onDeletedLocal } = props;
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const beforeRef = useRef<HTMLInputElement>(null);
  const afterRef = useRef<HTMLInputElement>(null);
  const index = useMemo(() => spotIndex(data.map), [data.map]);
  const spot = order.mapSpotId ? index.get(order.mapSpotId) ?? null : null;
  const byId = useMemo(() => new Map(reports.map((report) => [report.id, report])), [reports]);
  const linked = order.reportIds.map((id) => byId.get(id)).filter((report): report is StaffReport => Boolean(report));
  const timeline = useMemo(() => repairTimeline(order, data.workOrders, reports, data.map), [order, data.workOrders, reports, data.map]);
  const base = `/api/staff/work-orders/${encodeURIComponent(order.id)}`;
  const q = `?schoolId=${encodeURIComponent(schoolId)}`;

  useEffect(() => { setEditing(false); setError(""); setNotice(""); }, [order.id]);

  const upload = async (kind: "before" | "after", files: FileList | null) => {
    if (!files?.length) return;
    const room = WORK_ORDER_LIMITS.photos - (kind === "before" ? order.beforePhotos.length : order.afterPhotos.length);
    if (files.length > room) { setError(`수리 ${kind === "before" ? "전" : "후"} 사진은 ${WORK_ORDER_LIMITS.photos}장까지 올릴 수 있습니다. (지금 ${room}장 더 올릴 수 있음)`); return; }
    setBusy(kind); setError(""); setNotice("");
    try {
      const photos = await Promise.all([...files].map((file) => preparePhoto(file)));
      const json = await requestJson<{ data: ClientWorkOrder }>(`${base}/photos${q}`, { method: "POST", body: JSON.stringify({ kind, photos: photos.map((photo) => ({ dataUrl: photo.dataUrl, name: photo.name })) }) }, "사진을 올리지 못했습니다.");
      onSaved(json.data);
      setNotice(`수리 ${kind === "before" ? "전" : "후"} 사진 ${photos.length}장을 올렸습니다.`);
    } catch (err) { setError(errorText(err, "사진을 올리지 못했습니다.")); }
    finally { setBusy(null); if (beforeRef.current) beforeRef.current.value = ""; if (afterRef.current) afterRef.current.value = ""; }
  };
  const removePhoto = async (url: string) => {
    if (!window.confirm("이 사진을 지울까요? 되살릴 수 없습니다.")) return;
    setBusy("photo"); setError(""); setNotice("");
    try {
      const json = await requestJson<{ data: ClientWorkOrder }>(`${base}/photos/${url.replace(/^\/api\/photos\//, "")}${q}`, { method: "DELETE" }, "사진을 지우지 못했습니다.");
      onSaved(json.data);
    } catch (err) { setError(errorText(err, "사진을 지우지 못했습니다.")); }
    finally { setBusy(null); }
  };
  const remove = async () => {
    if (!window.confirm(`수리 작업 ${order.id} "${order.title}"을(를) 지울까요? 수리 전·후 사진도 지워지고 되살릴 수 없습니다. 이어진 신고는 그대로 남습니다.`)) return;
    setBusy("delete"); setError("");
    try {
      await requestJson(`${base}${q}`, { method: "DELETE" }, "수리 작업을 지우지 못했습니다.");
      onDeletedLocal(order.id);
    } catch (err) { setError(errorText(err, "수리 작업을 지우지 못했습니다.")); setBusy(null); }
  };
  const print = () => {
    const html = buildRepairOrderHtml({
      order: { ...order, statusLabel: WORK_ORDER_STATUS_LABEL[order.status] },
      schoolName,
      spotName: spot ? spotLabel(spot) : null,
      reports: linked,
      previous: timeline.previous.map((item) => ({ id: item.id, title: item.title, completedAt: item.completedAt, actualCost: item.actualCost })),
      origin: window.location.origin,
    });
    if (!openPrintWindow(html)) setError("팝업이 차단되어 요청서를 열 수 없습니다. 브라우저의 팝업 차단을 해제한 뒤 다시 시도해주세요.");
  };

  if (editing) {
    return <OrderForm {...props} initial={order} onDone={(saved) => { onSaved(saved); setEditing(false); setNotice("수리 작업을 저장했습니다."); }} onCancel={() => setEditing(false)} />;
  }

  const rows: Array<[string, string]> = [
    ["상태", WORK_ORDER_STATUS_LABEL[order.status]],
    ["장소", [order.place, spot ? `지도: ${spotLabel(spot)}` : null].filter(Boolean).join(" · ") || "미정"],
    ["문제 종류", order.category ?? "-"],
    ["담당", order.assignee ?? "미정"],
    ["업체", order.vendor ?? "-"],
    ["수리 예정일", order.scheduledDate ? formatPlannedDate(order.scheduledDate) : "미정"],
    ["예상 비용", formatWon(order.estimatedCost)],
    ["실제 비용", formatWon(order.actualCost)],
    ["만든 사람", `${order.createdBy} · ${dateText(order.createdAt)}`],
  ];
  if (order.completedAt) rows.push(["완료", dateText(order.completedAt)]);
  const gap = order.estimatedCost !== null && order.actualCost !== null ? order.actualCost - order.estimatedCost : null;

  return (
    <div className="space-y-4">
      {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>}
      {notice && <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</p>}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-mono text-xs text-slate-500">{order.id}</p>
            <h2 className="mt-0.5 text-xl text-slate-900">{order.title}</h2>
            <p className={`mt-1 text-sm font-semibold ${STATUS_TONE[order.status]}`}>{WORK_ORDER_STATUS_LABEL[order.status]}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setEditing(true)} className="h-9 rounded-lg bg-blue-600 px-3.5 text-sm font-bold text-white hover:bg-blue-700">고치기</button>
            <button type="button" onClick={print} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:border-slate-400"><Printer className="h-4 w-4" />요청서 인쇄 · PDF</button>
            {canDelete && <button type="button" onClick={() => void remove()} disabled={busy !== null} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-rose-200 bg-white px-3 text-sm font-semibold text-rose-700 disabled:opacity-50"><Trash2 className="h-4 w-4" />지우기</button>}
          </div>
        </div>
        <dl className="mt-4 grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          {rows.map(([label, value]) => <div key={label} className="flex gap-3 border-b border-slate-100 pb-2"><dt className="w-24 shrink-0 text-slate-500">{label}</dt><dd className="min-w-0 text-slate-900">{value}</dd></div>)}
        </dl>
        {gap !== null && <p className={`mt-2 text-sm ${gap > 0 ? "text-rose-700" : "text-slate-600"}`}>실제 비용이 예상보다 {gap === 0 ? "같습니다" : `${formatWon(Math.abs(gap))} ${gap > 0 ? "많습니다" : "적습니다"}`}{order.estimatedCost ? ` (${Math.round((order.actualCost! / order.estimatedCost) * 100)}%)` : ""}.</p>}
        {order.description && <p className="mt-3 whitespace-pre-wrap text-sm leading-relaxed text-slate-800">{order.description}</p>}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
        <h3 className="text-[15px] font-bold text-slate-900">이어진 신고 {order.reportIds.length}건</h3>
        {order.reportIds.length === 0 ? <p className="mt-2 text-sm text-slate-500">이은 신고가 없습니다. '고치기'에서 신고를 이을 수 있습니다.</p> : (
          <ul className="mt-2 divide-y divide-slate-100">
            {order.reportIds.map((id) => {
              const report = byId.get(id);
              return (
                <li key={id}>
                  <button type="button" disabled={!report} onClick={() => report && onOpenReport(id)} className="flex w-full items-center gap-2 py-2 text-left text-sm hover:bg-slate-50 disabled:cursor-default">
                    <span className="shrink-0 font-mono text-xs text-slate-500">{id}</span>
                    <span className="min-w-0 flex-1 truncate">{report?.title ?? "지워졌거나 목록에 없는 신고"}</span>
                    <span className="shrink-0 text-xs text-slate-500">{report ? STATUS_MAP[report.status]?.label : ""}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
        <h3 className="text-[15px] font-bold text-slate-900">수리 전 · 후 사진</h3>
        <p className="mt-0.5 text-xs text-slate-500">학교 운영진·교사만 봅니다. 종류마다 {WORK_ORDER_LIMITS.photos}장까지.</p>
        <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2">
          {(["before", "after"] as const).map((kind) => {
            const photos = kind === "before" ? order.beforePhotos : order.afterPhotos;
            const ref = kind === "before" ? beforeRef : afterRef;
            return (
              <div key={kind}>
                <div className="flex items-center justify-between"><h4 className="text-sm font-semibold text-slate-800">수리 {kind === "before" ? "전" : "후"} ({photos.length})</h4>
                  {photos.length < WORK_ORDER_LIMITS.photos && <button type="button" onClick={() => ref.current?.click()} disabled={busy !== null} className="inline-flex items-center gap-1 text-sm font-semibold text-blue-700 disabled:opacity-50">{busy === kind ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImagePlus className="h-4 w-4" />}사진 올리기</button>}
                  <input ref={ref} type="file" accept="image/*" multiple className="hidden" onChange={(event) => void upload(kind, event.target.files)} />
                </div>
                {photos.length === 0 ? <p className="mt-2 rounded-lg bg-slate-50 px-3 py-5 text-center text-xs text-slate-500">사진 없음</p> : (
                  <ul className="mt-2 grid grid-cols-2 gap-2">
                    {photos.map((photo, i) => (
                      <li key={photo.url} className="relative">
                        <a href={photo.url} target="_blank" rel="noreferrer"><img src={photo.url} alt={`수리 ${kind === "before" ? "전" : "후"} 사진 ${i + 1}`} className="aspect-[4/3] w-full rounded-lg border border-slate-200 object-cover" /></a>
                        <button type="button" onClick={() => void removePhoto(photo.url)} disabled={busy !== null} aria-label={`수리 ${kind === "before" ? "전" : "후"} 사진 ${i + 1} 지우기`} className="absolute right-1 top-1 rounded-md bg-white/90 p-1 text-slate-600 shadow-sm hover:text-rose-600"><Trash2 className="h-3.5 w-3.5" /></button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
        <h3 className="text-[15px] font-bold text-slate-900">같은 곳의 수리 이력 · 재고장</h3>
        <p className="mt-0.5 text-xs text-slate-500">같은 곳 = 학교 지도 위치가 같거나, 지도 위치가 없으면 장소 글이 같은 것. 재고장 = 수리를 마친 뒤 90일 안에 같은 곳에서 같은 종류로 들어온 신고.</p>
        <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <h4 className="text-sm font-semibold text-slate-800">지난 수리 {timeline.previous.length}건</h4>
            {timeline.previous.length === 0 ? <p className="mt-1 text-xs text-slate-500">이 곳에서 먼저 끝낸 수리가 없습니다.</p> : (
              <ul className="mt-1 divide-y divide-slate-100 text-sm">
                {timeline.previous.map((item) => <li key={item.id} className="py-1.5"><span className="font-mono text-xs text-slate-500">{item.id}</span> {item.title}<span className="block text-xs text-slate-500">{item.completedAt ? `${new Date(item.completedAt).toLocaleDateString("ko-KR")} 완료` : ""} · {formatWon(item.actualCost)}</span></li>)}
              </ul>
            )}
          </div>
          <div>
            <h4 className={`text-sm font-semibold ${timeline.refaults.length ? "text-rose-700" : "text-slate-800"}`}>수리 뒤 다시 들어온 신고 {timeline.refaults.length}건</h4>
            {order.status !== "done" ? <p className="mt-1 text-xs text-slate-500">수리를 완료로 바꾸면 그 뒤 들어오는 같은 곳 신고를 셉니다.</p> : timeline.refaults.length === 0 ? <p className="mt-1 text-xs text-slate-500">아직 없습니다.</p> : (
              <ul className="mt-1 divide-y divide-slate-100 text-sm">
                {timeline.refaults.map((report) => <li key={report.id}><button type="button" onClick={() => onOpenReport(report.id)} className="w-full py-1.5 text-left hover:bg-slate-50"><span className="font-mono text-xs text-slate-500">{report.id}</span> {report.title}<span className="block text-xs text-slate-500">{new Date(report.createdAt).toLocaleDateString("ko-KR")} 접수 · {STATUS_MAP[report.status]?.label}</span></button></li>)}
              </ul>
            )}
          </div>
        </div>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
        <h3 className="text-[15px] font-bold text-slate-900">작업 기록</h3>
        <ol className="mt-2 space-y-1.5 text-sm">
          {[...order.history].reverse().map((entry, i) => (
            <li key={`${entry.at}-${i}`} className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-2">
              <span className="text-xs tabular-nums text-slate-500">{dateText(entry.at)}</span>
              <span className="text-slate-800"><b className="font-semibold">{HISTORY_LABEL[entry.action]}</b> {entry.from ? `${entry.from} → ` : ""}{entry.to ?? ""} <span className="text-xs text-slate-500">· {entry.by}</span></span>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
