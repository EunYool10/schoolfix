import { useMemo, useState } from "react";
import { CalendarClock, Loader2 } from "lucide-react";
import type { StaffReport } from "../../types";
import { analyzeFacilities, ANALYSIS_WINDOW_DAYS, MIN_EVENTS_FOR_PREDICTION, MIN_REPORTS_FOR_ANALYSIS, type Confidence, type PlaceInsight } from "../../utils/facilityInsights";
import { formatPlannedDate } from "../../utils/plannedDate";
import { cycleLabel, type InspectionItem } from "../../utils/inspections";
import { PanelState } from "../PanelState";
import { errorText, requestJson, type FacilityData } from "./facilityData";

interface Props {
  schoolId: string;
  data: FacilityData;
  reports: StaffReport[];
  loaded: boolean;
  inspections: InspectionItem[];
  multiRoomLocationIds: Set<string>;
  onOpenReport: (id: string) => void;
  /** 점검 추천을 정기 점검에 등록했을 때 */
  onInspectionAdded: () => void;
}

const CONFIDENCE_HELP: Record<Confidence, string> = {
  높음: "고장 간격이 고르고 기록이 많습니다",
  보통: "간격이 조금 들쭉날쭉하거나 기록이 적습니다",
  낮음: "간격이 많이 다르거나 기록이 적어 참고만 하세요",
};
const confidenceTone = (value: Confidence) => (value === "높음" ? "text-slate-900" : value === "보통" ? "text-slate-700" : "text-slate-500");

function ConfidenceText({ value }: { value: Confidence }) {
  return <span className={`font-semibold ${confidenceTone(value)}`} title={CONFIDENCE_HELP[value]}>믿을 만한 정도 {value}</span>;
}

/** 장소 한 곳 — 위: 실제 기록, 아래: 기록으로 계산한 예상 (테두리 점선으로 구분) */
function PlaceCard({ place, onOpenReport }: { place: PlaceInsight; onOpenReport: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const p = place.prediction;
  return (
    <li className="rounded-2xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="min-w-0 text-[15px] font-bold text-slate-900">{place.label}</h3>
        <span className="text-xs text-slate-500">{place.spotId ? "학교 지도 위치" : "신고에 적은 장소로 묶음"}</span>
      </div>
      <div className="mt-2">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">실제 기록</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-slate-800">
          {place.facts.map((fact) => <li key={fact}>{fact}</li>)}
          {!place.inspection && <li className="text-amber-800">이 곳을 보는 정기 점검 항목이 없습니다</li>}
        </ul>
      </div>
      <div className="mt-3 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-3 py-2.5">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">예상 (기록으로 계산 · 실제로 일어난 일이 아닙니다)</p>
        {p ? (
          <>
            <p className="mt-1 text-sm text-slate-900">
              <b>{p.category}</b> 다음 고장 예상 <b className={p.overdue ? "text-rose-700" : ""}>{formatPlannedDate(p.nextDate)}</b>{p.overdue ? " (예상일 지남)" : ""} · 약 {p.intervalDays}일 간격 · <ConfidenceText value={p.confidence} />
            </p>
            <p className="mt-0.5 text-xs leading-relaxed text-slate-600">근거: {p.basis}</p>
          </>
        ) : <p className="mt-1 text-xs text-slate-600">같은 종류의 고장이 {MIN_EVENTS_FOR_PREDICTION}번 이상(3일 안에 들어온 신고는 한 번으로) 있어야 다음 고장을 계산합니다.</p>}
      </div>
      <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open} className="mt-2 text-xs font-semibold text-blue-700 hover:underline">{open ? "신고 접기" : `신고 ${place.reportIds.length}건 보기`}</button>
      {open && (
        <ul className="mt-1 flex flex-wrap gap-1.5">
          {place.reportIds.map((id) => <li key={id}><button type="button" onClick={() => onOpenReport(id)} className="rounded-md border border-slate-200 px-2 py-1 font-mono text-xs text-slate-700 hover:border-slate-400">{id}</button></li>)}
        </ul>
      )}
    </li>
  );
}

/**
 * 시설 분석 — 자주 고장 나는 곳, 문제 종류별 재고장 패턴, 점검을 권하는 곳.
 * 지난 1년 신고·수리·점검 기록으로 계산한다(외부 서비스에 보내지 않는다). 실제 기록과 예상을 나눠 보여 주고, 예상에는 근거와 믿을 만한 정도를 붙인다.
 */
export function FacilityInsightsPanel({ schoolId, data, reports, loaded, inspections, multiRoomLocationIds, onOpenReport, onInspectionAdded }: Props) {
  const [showAll, setShowAll] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [added, setAdded] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const analysis = useMemo(() => analyzeFacilities(reports, {
    map: data.map,
    inspections: inspections.map(({ id, name, locationType, place }) => ({ id, name, locationType, place })),
    workOrders: data.workOrders.map(({ id, reportIds, status, actualCost }) => ({ id, reportIds, status, actualCost })),
    multiRoomLocationIds,
  }), [reports, data.map, data.workOrders, inspections, multiRoomLocationIds]);

  if (!loaded) return <PanelState kind="loading" title="신고 기록을 받는 중입니다" />;
  if (analysis.analyzed === 0) return <PanelState kind="empty" title={`지난 ${ANALYSIS_WINDOW_DAYS}일 동안 들어온 신고가 없습니다.`}>신고가 쌓이면 자주 고장 나는 곳과 다시 고장 나는 패턴을 계산합니다.</PanelState>;

  const addInspection = async (key: string, body: { name: string; locationType: string; place: string; cycleDays: number }) => {
    setAdding(key); setError(""); setNotice("");
    try {
      await requestJson(`/api/staff/inspections?schoolId=${encodeURIComponent(schoolId)}`, { method: "POST", body: JSON.stringify({ ...body, locationType: data.locations.types.includes(body.locationType) ? body.locationType : null }) }, "정기 점검에 등록하지 못했습니다.");
      setAdded((current) => new Set(current).add(key));
      setNotice(`"${body.name}"을(를) 정기 점검(${cycleLabel(body.cycleDays)})에 등록했습니다.`);
      onInspectionAdded();
    } catch (err) { setError(errorText(err, "정기 점검에 등록하지 못했습니다.")); }
    finally { setAdding(null); }
  };

  const places = showAll ? analysis.places : analysis.places.slice(0, 6);
  return (
    <div className="space-y-5">
      <p className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm leading-relaxed text-slate-700">
        지난 {ANALYSIS_WINDOW_DAYS}일 신고 <b>{analysis.analyzed}건</b>과 수리·점검 기록으로 계산했습니다. <b>실제 기록</b>과 <b>예상</b>을 나눠 보여 주며, 예상에는 근거와 믿을 만한 정도를 붙였습니다.
        {!analysis.enough && <span className="mt-1 block text-amber-800">신고가 {MIN_REPORTS_FOR_ANALYSIS}건보다 적어 패턴이 흔들릴 수 있습니다. 예상은 참고만 하세요.</span>}
      </p>
      {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>}
      {notice && <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</p>}

      <section>
        <h2 className="text-lg text-slate-900">점검을 권하는 곳 <span className="text-sm text-slate-500">{analysis.suggestions.length}곳</span></h2>
        <p className="mt-0.5 text-xs text-slate-500">정기 점검 항목이 없고, 다시 고장 났거나 최근 90일에 신고가 3건 넘게 들어온 곳</p>
        {analysis.suggestions.length === 0 ? <PanelState kind="empty" compact>지금 기록으로는 따로 점검을 권할 곳이 없습니다.</PanelState> : (
          <ul className="mt-2 divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-white">
            {analysis.suggestions.map((item) => (
              <li key={item.key} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="min-w-[14rem] flex-1">
                  <p className="text-sm font-semibold text-slate-900">{item.name}</p>
                  <p className="text-xs text-slate-500">{item.place} · 권하는 주기 {cycleLabel(item.cycleDays)} · 근거: {item.reason} · <span title={CONFIDENCE_HELP[item.confidence]}>믿을 만한 정도 {item.confidence}</span></p>
                </div>
                {added.has(item.key) ? <span className="text-sm font-semibold text-emerald-700">등록함</span> : (
                  <button type="button" onClick={() => void addInspection(item.key, { name: item.name, locationType: item.locationType, place: item.place, cycleDays: item.cycleDays })} disabled={adding !== null} className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:border-slate-400 disabled:opacity-50">{adding === item.key ? <Loader2 className="h-4 w-4 animate-spin" /> : <CalendarClock className="h-4 w-4" />}정기 점검에 등록</button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="text-lg text-slate-900">자주 고장 나는 곳 <span className="text-sm text-slate-500">{analysis.places.length}곳</span></h2>
        <p className="mt-0.5 text-xs text-slate-500">같은 곳에서 신고가 2건 이상 들어온 곳. 다시 고장 난 횟수와 신고 수가 많은 순서</p>
        {analysis.places.length === 0 ? <PanelState kind="empty" compact>같은 곳에서 두 번 넘게 들어온 신고가 없습니다.</PanelState> : (
          <>
            <ul className="mt-2 grid gap-3 xl:grid-cols-2">{places.map((place) => <PlaceCard key={place.key} place={place} onOpenReport={onOpenReport} />)}</ul>
            {analysis.places.length > places.length && <button type="button" onClick={() => setShowAll(true)} className="mt-2 text-sm font-semibold text-blue-700 hover:underline">나머지 {analysis.places.length - places.length}곳 더 보기</button>}
          </>
        )}
      </section>

      <section>
        <h2 className="text-lg text-slate-900">장소 · 문제 종류별 재고장 패턴</h2>
        <p className="mt-0.5 text-xs text-slate-500">같은 장소 유형·같은 문제 종류 신고가 3건 이상인 묶음. 재고장률은 처리 완료가 3건 이상일 때만 계산합니다.</p>
        {analysis.patterns.length === 0 ? <PanelState kind="empty" compact>아직 묶을 만큼 기록이 쌓이지 않았습니다.</PanelState> : (
          <div className="mt-2 overflow-x-auto rounded-2xl border border-slate-200 bg-white">
            <table className="w-full min-w-[620px] text-sm">
              <thead><tr className="border-b border-slate-200 text-left text-[11px] text-slate-500"><th scope="col" className="px-4 py-2 font-semibold">장소 유형</th><th scope="col" className="py-2 font-semibold">문제 종류</th><th scope="col" className="py-2 text-right font-semibold">신고</th><th scope="col" className="py-2 text-right font-semibold">완료</th><th scope="col" className="py-2 text-right font-semibold">다시 고장</th><th scope="col" className="py-2 text-right font-semibold">재고장률</th><th scope="col" className="py-2 text-right font-semibold">다시 고장까지</th><th scope="col" className="px-4 py-2 text-right font-semibold">믿을 만한 정도</th></tr></thead>
              <tbody>
                {analysis.patterns.map((row) => (
                  <tr key={`${row.locationType}-${row.category}`} className="border-t border-slate-100">
                    <th scope="row" className="px-4 py-2 text-left font-semibold text-slate-800">{row.locationType}</th>
                    <td className="py-2">{row.category}</td>
                    <td className="py-2 text-right tabular-nums">{row.reports}</td>
                    <td className="py-2 text-right tabular-nums">{row.completed}</td>
                    <td className={`py-2 text-right tabular-nums ${row.recurrences ? "font-bold text-rose-700" : "text-slate-400"}`}>{row.recurrences}</td>
                    <td className="py-2 text-right tabular-nums">{row.recurrenceRate === null ? "-" : `${row.recurrenceRate}%`}</td>
                    <td className="py-2 text-right tabular-nums">{row.medianDaysToRecur === null ? "-" : `${row.medianDaysToRecur}일`}</td>
                    <td className={`px-4 py-2 text-right ${confidenceTone(row.confidence)}`}>{row.confidence}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
