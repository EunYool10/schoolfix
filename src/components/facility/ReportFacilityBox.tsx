import { useEffect, useMemo, useState } from "react";
import { Hammer, Loader2, MapPin, Plus } from "lucide-react";
import { STATUS_MAP, type StaffReport } from "../../types";
import { matchSpot, spotIndex, spotLabel } from "../../utils/facilityMap";
import { comparePastReports } from "../../utils/facilityInsights";
import { WORK_ORDER_LIMITS, WORK_ORDER_STATUS_LABEL } from "../../utils/maintenance";
import { PanelState } from "../PanelState";
import { reportPlace } from "../StaffReportPanel";
import { errorText, requestJson, type ClientWorkOrder, type FacilityStore } from "./facilityData";
import type { WorkOrderDraft } from "./WorkOrdersPanel";

interface Props {
  schoolId: string;
  report: StaffReport;
  reports: StaffReport[];
  facility: FacilityStore;
  /** 지도 위치·수리 작업 연결을 바꿨을 때 — 신고 목록(처리 이력)을 새로 받는다 */
  onReportChanged: () => void;
  onCreateWorkOrder: (draft: WorkOrderDraft) => void;
  onOpenWorkOrder: (id: string) => void;
  onOpenReport: (id: string) => void;
}

/**
 * 신고 상세의 시설 관리 칸 — 학교 지도 위치, 이 신고의 수리 작업, 비슷한 지난 신고.
 * 운영진·그 학교 교사 모두 쓴다.
 */
export function ReportFacilityBox({ schoolId, report, reports, facility, onReportChanged, onCreateWorkOrder, onOpenWorkOrder, onOpenReport }: Props) {
  const { data, state, multiRoomLocationIds } = facility;
  const [spotId, setSpotId] = useState("");
  const [orderId, setOrderId] = useState("");
  const [busy, setBusy] = useState<"spot" | "order" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const index = useMemo(() => spotIndex(data?.map ?? null), [data?.map]);
  const match = useMemo(() => (data ? matchSpot(report, data.map, index) : null), [report, data, index]);
  const linkedOrders = (data?.workOrders ?? []).filter((order) => order.reportIds.includes(report.id));
  const openOrders = (data?.workOrders ?? []).filter((order) => order.status !== "done" && order.status !== "cancelled" && !order.reportIds.includes(report.id) && order.reportIds.length < WORK_ORDER_LIMITS.reports);
  const similar = useMemo(() => comparePastReports(report, reports, { map: data?.map ?? null, multiRoomLocationIds, limit: 3 }), [report, reports, data?.map, multiRoomLocationIds]);

  useEffect(() => { setSpotId(match?.spotId ?? ""); setOrderId(""); setError(""); setNotice(""); }, [report.id, match?.spotId]);

  const saveSpot = async (value: string | null) => {
    setBusy("spot"); setError(""); setNotice("");
    try {
      await requestJson(`/api/staff/reports/${encodeURIComponent(report.id)}/map-spot?schoolId=${encodeURIComponent(schoolId)}`, { method: "POST", body: JSON.stringify({ spotId: value }) }, "지도 위치를 저장하지 못했습니다.");
      setNotice(value ? "지도 위치를 저장했습니다." : "직접 지정을 지웠습니다. 장소 이름이 한 곳에만 맞으면 자동으로 이어집니다.");
      onReportChanged();
    } catch (err) { setError(errorText(err, "지도 위치를 저장하지 못했습니다.")); }
    finally { setBusy(null); }
  };

  const linkOrder = async () => {
    const order = openOrders.find((item) => item.id === orderId);
    if (!order) return;
    setBusy("order"); setError(""); setNotice("");
    try {
      const json = await requestJson<{ data: ClientWorkOrder }>(`/api/staff/work-orders/${encodeURIComponent(order.id)}?schoolId=${encodeURIComponent(schoolId)}`, { method: "PATCH", body: JSON.stringify({ reportIds: [...order.reportIds, report.id], baseUpdatedAt: order.updatedAt }) }, "수리 작업에 잇지 못했습니다.");
      facility.putOrder(json.data);
      setOrderId("");
      setNotice(`수리 작업 ${order.id}에 이었습니다.`);
      onReportChanged();
    } catch (err) { setError(errorText(err, "수리 작업에 잇지 못했습니다.")); }
    finally { setBusy(null); }
  };

  const heading = "flex items-center gap-1.5 text-xs font-semibold text-slate-500";
  return (
    <div className="space-y-4 rounded-xl border border-slate-200 px-4 py-3.5 text-sm">
      {state.status === "loading" && <PanelState kind="loading" compact title="학교 지도와 수리 작업을 불러오는 중입니다" />}
      {state.status === "error" && <PanelState kind={state.denied ? "denied" : "error"} compact title={state.message} onRetry={state.denied ? undefined : () => void facility.reload()} />}
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      {notice && <p role="status" className="text-sm text-emerald-700">{notice}</p>}

      {data && (
        <>
          <div>
            <h3 className={heading}><MapPin className="h-3.5 w-3.5" />학교 지도 위치</h3>
            {index.size === 0 ? <p className="mt-1 text-slate-500">학교 지도에 찍은 위치가 없습니다.{data.canEditMap ? " '학교 지도' 메뉴에서 건물·층·위치를 등록하세요." : ""}</p> : (
              <>
                <p className="mt-1 text-slate-800">
                  {match ? <>{spotLabel(index.get(match.spotId))} <span className="text-xs text-slate-500">· {match.how === "manual" ? "직접 지정" : `자동 연결 — ${match.reason}`}</span></> : <span className="text-slate-500">아직 지도 위치에 잇지 않았습니다.</span>}
                </p>
                <div className="mt-2 flex gap-2">
                  <select value={spotId} onChange={(event) => setSpotId(event.target.value)} aria-label="지도 위치 고르기" className="h-9 min-w-0 flex-1 px-2 text-sm">
                    <option value="">위치 고르기</option>
                    {[...index.values()].map((place) => <option key={place.spot.id} value={place.spot.id}>{spotLabel(place)}</option>)}
                  </select>
                  <button type="button" onClick={() => void saveSpot(spotId)} disabled={!spotId || busy !== null || (match?.how === "manual" && match.spotId === spotId)} className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 disabled:opacity-50">{busy === "spot" && <Loader2 className="h-4 w-4 animate-spin" />}{match?.how === "auto" && match.spotId === spotId ? "이 위치로 확정" : "저장"}</button>
                </div>
                {match?.how === "manual" && <button type="button" onClick={() => void saveSpot(null)} disabled={busy !== null} className="mt-1.5 text-xs font-semibold text-slate-500 hover:text-slate-800">직접 지정 지우기</button>}
              </>
            )}
          </div>

          <div>
            <h3 className={heading}><Hammer className="h-3.5 w-3.5" />수리 작업</h3>
            {linkedOrders.length === 0 ? <p className="mt-1 text-slate-500">이 신고에 이은 수리 작업이 없습니다.</p> : (
              <ul className="mt-1 divide-y divide-slate-100">
                {linkedOrders.map((order) => (
                  <li key={order.id}><button type="button" onClick={() => onOpenWorkOrder(order.id)} className="flex w-full items-center gap-2 py-1.5 text-left hover:bg-slate-50"><span className="shrink-0 font-mono text-xs text-slate-500">{order.id}</span><span className="min-w-0 flex-1 truncate font-semibold text-slate-900">{order.title}</span><span className="shrink-0 text-xs text-slate-600">{WORK_ORDER_STATUS_LABEL[order.status]}</span></button></li>
                ))}
              </ul>
            )}
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" onClick={() => onCreateWorkOrder({ title: report.title?.slice(0, WORK_ORDER_LIMITS.title) || `${report.locationType || report.location} ${report.category}`, place: reportPlace(report).slice(0, WORK_ORDER_LIMITS.place), category: report.category, mapSpotId: match?.spotId ?? null, reportIds: [report.id] })} className="inline-flex h-9 items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:border-slate-400"><Plus className="h-4 w-4" />수리 작업 만들기</button>
              {openOrders.length > 0 && (
                <span className="flex min-w-[14rem] flex-1 gap-2">
                  <select value={orderId} onChange={(event) => setOrderId(event.target.value)} aria-label="이을 수리 작업" className="h-9 min-w-0 flex-1 px-2 text-sm"><option value="">진행 중인 작업에 잇기…</option>{openOrders.map((order) => <option key={order.id} value={order.id}>{order.id} · {order.title}</option>)}</select>
                  <button type="button" onClick={() => void linkOrder()} disabled={!orderId || busy !== null} className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 disabled:opacity-50">{busy === "order" && <Loader2 className="h-4 w-4 animate-spin" />}잇기</button>
                </span>
              )}
            </div>
          </div>
        </>
      )}

      <div>
        <h3 className={heading}>비슷한 다른 신고</h3>
        {similar.length === 0 ? <p className="mt-1 text-slate-500">같은 곳·같은 종류·비슷한 글의 다른 신고가 없습니다.</p> : (
          <ul className="mt-1 divide-y divide-slate-100">
            {similar.map(({ report: past, score, reasons }) => (
              <li key={past.id}>
                <button type="button" onClick={() => onOpenReport(past.id)} className="block w-full py-1.5 text-left hover:bg-slate-50">
                  <span className="flex items-baseline gap-2"><span className="min-w-0 flex-1 truncate font-semibold text-slate-900">{past.title || "시설 문제 신고"}</span><span className="shrink-0 text-xs tabular-nums text-slate-500">비슷함 {score}점</span></span>
                  <span className="block truncate text-xs text-slate-500">{past.id} · {new Date(past.createdAt).toLocaleDateString("ko-KR")} · {STATUS_MAP[past.status]?.label} · {reasons.join(", ")}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-1 text-[11px] text-slate-500">점수 = 같은 곳 40 + 같은 종류 20 + 글이 겹치는 정도 40. 55점 이상만 보여 줍니다.</p>
      </div>
    </div>
  );
}
