import { useEffect, useMemo, useState } from "react";
import type { StaffReport } from "../../types";
import { computeSafetyScore, MIN_ITEMS_FOR_TOTAL, SCORE_PERIOD_DAYS, type ScoreKey } from "../../utils/safetyScore";
import type { InspectionItem } from "../../utils/inspections";
import { PanelState } from "../PanelState";
import { errorText, isDenied, requestJson } from "./facilityData";

interface Props {
  schoolName: string;
  reports: StaffReport[];
  loaded: boolean;
  inspections: InspectionItem[];
  /** 모든 학교 비교는 운영진만 */
  canCompare: boolean;
}

interface SchoolRow {
  schoolId: string;
  schoolName: string;
  reports: number;
  score: number | null;
  grade: string | null;
  items: Array<{ key: ScoreKey; label: string; score: number | null; sample: number; minSample: number }>;
}

const gradeTone = (score: number | null) => (score === null ? "text-slate-500" : score >= 75 ? "text-slate-900" : score >= 60 ? "text-amber-800" : "text-rose-700");

/**
 * 시설 관리 지표 (100점) — 다섯 항목을 실제 기록으로 계산한다.
 * 기록이 모자란 항목은 점수를 정하지 않고, 점수를 정한 항목이 3개보다 적으면 종합 점수도 정하지 않는다.
 */
export function SafetyScorePanel({ schoolName, reports, loaded, inspections, canCompare }: Props) {
  const [periodDays, setPeriodDays] = useState(90);
  const result = useMemo(() => computeSafetyScore(reports, inspections, { periodDays }), [reports, inspections, periodDays]);
  const [rows, setRows] = useState<{ data: SchoolRow[]; without: number } | null>(null);
  const [rowsState, setRowsState] = useState<{ kind: "idle" | "loading" | "error" | "denied"; message?: string }>({ kind: "idle" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!canCompare) return;
    let cancelled = false;
    setRowsState({ kind: "loading" });
    requestJson<{ data: SchoolRow[]; schoolsWithoutData: number }>(`/api/staff/safety-scores?periodDays=${periodDays}`, {}, "모든 학교 지표를 불러오지 못했습니다.")
      .then((json) => { if (!cancelled) { setRows({ data: json.data, without: json.schoolsWithoutData }); setRowsState({ kind: "idle" }); } })
      .catch((err) => { if (!cancelled) setRowsState({ kind: isDenied(err) ? "denied" : "error", message: errorText(err, "모든 학교 지표를 불러오지 못했습니다.") }); });
    return () => { cancelled = true; };
  }, [canCompare, periodDays, attempt]);

  if (!loaded) return <PanelState kind="loading" title="신고 기록을 받는 중입니다" />;
  const scored = result.items.filter((item) => item.score !== null).length;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">{schoolName} · 최근 {periodDays}일 기록</p>
        <div role="group" aria-label="기간" className="inline-flex overflow-hidden rounded-xl border border-slate-300 bg-white text-sm">
          {SCORE_PERIOD_DAYS.map((days) => (
            <button key={days} type="button" onClick={() => setPeriodDays(days)} aria-pressed={periodDays === days} className={`border-l border-slate-200 px-3 py-1.5 first:border-l-0 ${periodDays === days ? "bg-blue-600 font-bold text-white" : "text-slate-600 hover:bg-slate-50"}`}>{days === 365 ? "1년" : `${days}일`}</button>
          ))}
        </div>
      </div>

      <section className="grid grid-cols-1 gap-4 rounded-2xl border border-slate-200 bg-white p-5 md:grid-cols-[220px_minmax(0,1fr)]">
        <div className="border-b border-slate-100 pb-4 md:border-b-0 md:border-r md:pb-0 md:pr-5">
          <p className="text-xs font-semibold text-slate-500">종합 점수</p>
          {result.score === null ? (
            <>
              <p className="mt-1 text-3xl font-bold text-slate-400">보류</p>
              <p className="mt-1 text-xs leading-relaxed text-slate-600">{result.pending}</p>
            </>
          ) : (
            <>
              <p className={`mt-1 text-4xl font-bold tabular-nums ${gradeTone(result.score)}`}>{result.score}<span className="ml-1 text-base font-semibold text-slate-500">/ 100</span></p>
              <p className={`mt-1 text-sm font-bold ${gradeTone(result.score)}`}>{result.grade}</p>
              <p className="mt-1 text-xs text-slate-500">점수를 정한 {scored}개 항목의 평균</p>
            </>
          )}
          <p className="mt-3 text-[11px] leading-relaxed text-slate-500">90점 이상 우수 · 75점 이상 양호 · 60점 이상 보통 · 그 밑은 개선 필요. 항목이 {MIN_ITEMS_FOR_TOTAL}개보다 적게 계산되면 종합 점수를 정하지 않습니다.</p>
        </div>
        <ul className="divide-y divide-slate-100">
          {result.items.map((item) => (
            <li key={item.key} className="grid grid-cols-1 gap-x-4 gap-y-1 py-2.5 sm:grid-cols-[9rem_5rem_minmax(0,1fr)]">
              <span className="text-sm font-semibold text-slate-900">{item.label}</span>
              <span className={`text-sm font-bold tabular-nums ${gradeTone(item.score)}`}>{item.score === null ? "기록 부족" : `${item.score}점`}</span>
              <span className="text-sm text-slate-700">
                {item.value}
                <span className="block text-xs text-slate-500">{item.rule}{item.score === null ? ` · ${item.minSample}건 이상 필요 (지금 ${item.sample}건)` : ""}</span>
              </span>
            </li>
          ))}
        </ul>
      </section>

      {canCompare && (
        <section>
          <h2 className="text-lg text-slate-900">모든 학교 비교</h2>
          <p className="mt-0.5 text-xs text-slate-500">같은 기간, 같은 계산. 신고·점검 기록이 하나도 없는 학교는 빼고 셉니다.</p>
          {rowsState.kind === "loading" ? <PanelState kind="loading" compact /> : rowsState.kind === "denied" ? <PanelState kind="denied" compact>모든 학교 비교는 운영진만 볼 수 있습니다.</PanelState> : rowsState.kind === "error" ? <PanelState kind="error" compact title={rowsState.message} onRetry={() => setAttempt((n) => n + 1)} /> : rows && rows.data.length === 0 ? <PanelState kind="empty" compact>기록이 있는 학교가 없습니다.</PanelState> : rows && (
            <div className="mt-2 overflow-x-auto rounded-2xl border border-slate-200 bg-white">
              <table className="w-full min-w-[720px] text-sm">
                <thead><tr className="border-b border-slate-200 text-left text-[11px] text-slate-500"><th scope="col" className="px-4 py-2 font-semibold">학교</th><th scope="col" className="py-2 text-right font-semibold">종합</th>{rows.data[0]?.items.map((item) => <th key={item.key} scope="col" className="py-2 text-right font-semibold">{item.label}</th>)}<th scope="col" className="px-4 py-2 text-right font-semibold">신고</th></tr></thead>
                <tbody>
                  {rows.data.map((row) => (
                    <tr key={row.schoolId} className="border-t border-slate-100">
                      <th scope="row" className="px-4 py-2 text-left font-semibold text-slate-800">{row.schoolName}</th>
                      <td className={`py-2 text-right font-bold tabular-nums ${gradeTone(row.score)}`}>{row.score === null ? "보류" : row.score}</td>
                      {row.items.map((item) => <td key={item.key} className={`py-2 text-right tabular-nums ${item.score === null ? "text-slate-400" : "text-slate-700"}`} title={item.score === null ? `기록 부족 (${item.sample}/${item.minSample}건)` : undefined}>{item.score === null ? "-" : item.score}</td>)}
                      <td className="px-4 py-2 text-right tabular-nums text-slate-600">{row.reports}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {rows.without > 0 && <p className="border-t border-slate-100 px-4 py-2 text-xs text-slate-500">기록이 없어 뺀 학교 {rows.without}곳</p>}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
