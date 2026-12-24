import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import { AlertTriangle, ChevronRight } from "lucide-react";
import { RISK_LEVEL_MAP, type StaffReport } from "../../types";
import { buildDashboard, DASHBOARD_PERIODS, formatDuration, type BreakdownRow } from "../../utils/dashboard";
import { computeSla, slaLabel } from "../../utils/sla";
import { CHART, ChartLegend, StatTile } from "../StatsCharts";
import { describeHistory, reportPlace } from "../StaffReportPanel";
import { PanelState } from "../PanelState";
import type { ClientMap, ClientWorkOrder } from "./facilityData";

type Go = "reports" | "workorders" | "inspections" | "map";

interface Props {
  reports: StaffReport[];
  /** 운영진 목록을 받았는지 (받기 전에는 공개 목록이라 이력이 비어 있다) */
  loaded: boolean;
  map: ClientMap | null;
  workOrders: ClientWorkOrder[];
  role: "staff" | "teacher";
  inspectionsDue: number;
  onOpenReport: (id: string) => void;
  /** 신고 관리 목록을 이 탭으로 연다 */
  onShowReports: (filter: string, risk?: string) => void;
  onGo: (section: Go) => void;
}

const won = (n: number) => n.toLocaleString("ko-KR");
const time = (iso: string) => new Date(iso).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** 누르면 그 목록으로 가는 지금 상태 타일 */
function ActionTile({ label, value, hint, alert, onClick }: { label: string; value: number; hint: string; alert?: boolean; onClick: () => void }) {
  const on = Boolean(alert) && value > 0;
  return (
    <button type="button" onClick={onClick} className={`group flex flex-col rounded-xl border bg-white p-4 text-left hover:border-slate-400 ${on ? "border-rose-200" : "border-slate-200"}`}>
      <span className="flex items-center gap-1 text-xs font-semibold" style={{ color: CHART.inkSecondary }}>
        {on && <AlertTriangle className="h-3.5 w-3.5" style={{ color: CHART.critical }} aria-hidden />}{label}
      </span>
      <span className="mt-1 text-2xl font-bold tabular-nums" style={{ color: on ? CHART.critical : CHART.ink }}>{won(value)}<span className="ml-0.5 text-sm font-semibold">건</span></span>
      <span className="mt-1 flex items-center justify-between gap-1 text-[11px]" style={{ color: CHART.muted }}>{hint}<ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-300 group-hover:text-slate-500" aria-hidden /></span>
    </button>
  );
}

function Box({ title, note, children, action }: { title: string; note?: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[15px] font-bold text-slate-900">{title}</h2>
        {action}
      </div>
      {note && <p className="mt-0.5 text-xs text-slate-500">{note}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

/** 건물·장소·종류별 — 신고 수 막대와 처리 중·기한 초과 숫자 */
function BreakdownTable({ rows, label, limit = 8 }: { rows: BreakdownRow[]; label: string; limit?: number }) {
  if (rows.length === 0) return <p className="rounded-lg bg-slate-50 px-3 py-6 text-center text-xs text-slate-500">해당 기간에 신고가 없습니다.</p>;
  const max = Math.max(...rows.map((row) => row.total), 1);
  return (
    <table className="w-full text-sm">
      <caption className="sr-only">{label}별 신고 수, 처리 중, 기한 초과</caption>
      <thead><tr className="text-left text-[11px] text-slate-500"><th scope="col" className="pb-1.5 font-semibold">{label}</th><th scope="col" className="w-12 pb-1.5 text-right font-semibold">신고</th><th scope="col" className="w-14 pb-1.5 text-right font-semibold">처리 중</th><th scope="col" className="w-14 pb-1.5 text-right font-semibold">기한 초과</th></tr></thead>
      <tbody>
        {rows.slice(0, limit).map((row) => (
          <tr key={row.label} className="border-t border-slate-100">
            <th scope="row" className="py-1.5 pr-2 text-left font-normal">
              <span className="block truncate text-slate-800">{row.label}</span>
              <span className="mt-1 block h-1.5 rounded-full" style={{ background: CHART.track }}><span className="block h-full rounded-full" style={{ width: `${Math.max(4, (row.total / max) * 100)}%`, background: CHART.series1 }} /></span>
            </th>
            <td className="py-1.5 text-right tabular-nums text-slate-800">{row.total}</td>
            <td className="py-1.5 text-right tabular-nums text-slate-600">{row.open}</td>
            <td className={`py-1.5 text-right tabular-nums ${row.overdue ? "font-bold text-rose-600" : "text-slate-400"}`}>{row.overdue}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** 주별 접수·처리 완료 — 가로 막대 두 줄 (작은 화면에서도 읽히게) */
function WeeklyBars({ weeks }: { weeks: Array<{ weekStart: string; label: string; received: number; completed: number }> }) {
  const max = Math.max(1, ...weeks.map((w) => Math.max(w.received, w.completed)));
  return (
    <div>
      <ChartLegend items={[{ label: "접수", color: CHART.series1 }, { label: "처리 완료", color: CHART.series2 }]} />
      <ul className="mt-3 space-y-2">
        {weeks.map((week) => (
          <li key={week.weekStart} className="grid grid-cols-[3.2rem_minmax(0,1fr)_3.5rem] items-center gap-2 text-xs" aria-label={`${week.label} 주: 접수 ${week.received}건, 처리 완료 ${week.completed}건`}>
            <span className="tabular-nums text-slate-500">{week.label}주</span>
            <span className="space-y-1" aria-hidden>
              <span className="block h-2 rounded-r" style={{ width: `${(week.received / max) * 100}%`, minWidth: week.received ? 4 : 0, background: CHART.series1 }} />
              <span className="block h-2 rounded-r" style={{ width: `${(week.completed / max) * 100}%`, minWidth: week.completed ? 4 : 0, background: CHART.series2 }} />
            </span>
            <span className="text-right tabular-nums text-slate-700" aria-hidden>{week.received} · {week.completed}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * 현황 — 지금 처리할 일과 기간별 처리 성과를 한 화면에.
 * 모든 숫자는 받아 둔 신고 목록에서 바로 계산한다(따로 요청하지 않는다).
 */
export function DashboardPanel({ reports, loaded, map, workOrders, role, inspectionsDue, onOpenReport, onShowReports, onGo }: Props) {
  const [periodDays, setPeriodDays] = useState(30);
  const dash = useMemo(() => buildDashboard(reports, { periodDays, map }), [reports, periodDays, map]);
  const openRepairs = workOrders.filter((order) => order.status !== "done" && order.status !== "cancelled");
  const t = dash.totals;
  const periodLabel = DASHBOARD_PERIODS.find((p) => p.days === periodDays)?.label ?? `최근 ${periodDays}일`;
  const noBuildings = !map || map.buildings.length === 0;

  if (loaded && reports.length === 0) {
    return <PanelState kind="empty" title="아직 접수된 신고가 없습니다.">학생이 신고를 보내면 처리할 신고, 기한, 담당자별 업무량이 여기에 모입니다.</PanelState>;
  }

  return (
    <div className="space-y-5">
      <section aria-label="지금 처리할 일">
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-6">
          <ActionTile label="처리할 신고" value={t.open} hint="신고 관리" onClick={() => onShowReports("open")} />
          <ActionTile label="기한 초과" value={t.overdue} alert hint="기한 지난 것" onClick={() => onShowReports("overdue")} />
          <ActionTile label="처리 안 된 긴급" value={t.urgentOpen} alert hint="위험도 긴급" onClick={() => onShowReports("open", "긴급")} />
          <ActionTile label="진행 중인 수리" value={openRepairs.length} hint="수리 작업" onClick={() => onGo("workorders")} />
          <ActionTile label="오늘 점검할 곳" value={inspectionsDue} alert hint="정기 점검" onClick={() => onGo("inspections")} />
          {role === "staff" ? <ActionTile label="공개 전 검토" value={t.held} alert hint="검토 대기" onClick={() => onShowReports("moderation-held")} /> : <ActionTile label="담당자 없음" value={dash.byAssignee.find((row) => row.unassigned)?.open ?? 0} hint="처리할 신고 중" onClick={() => onShowReports("open")} />}
        </div>
        {!loaded && <p className="mt-2 text-xs text-slate-500">운영진 목록을 받는 중입니다. 처리 이력과 담당자 숫자는 잠시 뒤에 채워집니다.</p>}
      </section>

      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <h2 className="text-lg text-slate-900">{periodLabel} 처리 성과</h2>
        <div role="group" aria-label="기간" className="inline-flex overflow-hidden rounded-xl border border-slate-300 bg-white text-sm">
          {DASHBOARD_PERIODS.map((p) => (
            <button key={p.days} type="button" onClick={() => setPeriodDays(p.days)} aria-pressed={periodDays === p.days} className={`border-l border-slate-200 px-3 py-1.5 first:border-l-0 ${periodDays === p.days ? "bg-blue-600 font-bold text-white" : "text-slate-600 hover:bg-slate-50"}`}>{p.label.replace("최근 ", "")}</button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <StatTile label="접수" value={`${won(t.received)}건`} hint={`${periodLabel} 들어온 신고`} />
        <StatTile label="해결률" value={t.resolutionRate === null ? "-" : `${t.resolutionRate}%`} hint={t.received ? `접수 ${t.received}건 중 ${t.resolvedOfReceived}건 처리 완료` : "기간 안 접수가 없습니다"} />
        <StatTile label="처리 완료" value={`${won(t.completed)}건`} hint="기간 안에 끝낸 신고 (접수 시기 무관)" />
        <StatTile label="평균 처리 시간" value={formatDuration(t.avgHours)} hint="접수부터 처리 완료까지" />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Box title="먼저 볼 신고" note="기한이 지났거나 위험도 긴급·높음인 처리할 신고" action={dash.attentionTotal > dash.attention.length ? <button type="button" onClick={() => onShowReports("overdue")} className="text-xs font-semibold text-blue-700 hover:underline">기한 초과 목록 보기</button> : undefined}>
          {dash.attention.length === 0 ? <p className="rounded-lg bg-slate-50 px-3 py-6 text-center text-xs text-slate-500">기한이 지났거나 긴급·높음인 처리할 신고가 없습니다.</p> : (
            <ul className="-mx-2 divide-y divide-slate-100">
              {dash.attention.map((report) => {
                const sla = computeSla(report);
                return (
                  <li key={report.id}>
                    <button type="button" onClick={() => onOpenReport(report.id)} className="flex w-full items-start gap-3 rounded-lg px-2 py-2.5 text-left hover:bg-slate-50">
                      <span className="mt-0.5 w-9 shrink-0 text-xs font-bold" style={{ color: report.riskLevel === "긴급" ? CHART.critical : CHART.inkSecondary }}>{report.riskLevel ?? "-"}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-semibold text-slate-900">{report.title}</span>
                        <span className="block truncate text-xs text-slate-500">{report.id} · {reportPlace(report)}{report.assignee ? ` · ${report.assignee}` : " · 담당자 없음"}</span>
                      </span>
                      <span className={`shrink-0 text-xs ${sla.overdue ? "font-bold text-rose-600" : "text-slate-500"}`}>{slaLabel(sla)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {dash.attentionTotal > dash.attention.length && <p className="mt-2 text-xs text-slate-500">모두 {dash.attentionTotal}건 중 {dash.attention.length}건</p>}
        </Box>
        <Box title="주별 접수 · 처리 완료" note="최근 8주, 한 주는 월요일부터">
          <WeeklyBars weeks={dash.weeks} />
        </Box>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Box title="건물별" note={noBuildings ? "학교 지도에 건물을 등록하면 건물별로 묶입니다" : "학교 지도 위치·신고에 적은 건물 기준"} action={noBuildings ? <button type="button" onClick={() => onGo("map")} className="text-xs font-semibold text-blue-700 hover:underline">학교 지도</button> : undefined}>
          <BreakdownTable rows={dash.byBuilding} label="건물" />
        </Box>
        <Box title="장소별" note="기간 안 접수 + 지금 처리할 신고"><BreakdownTable rows={dash.byPlace} label="장소" /></Box>
        <Box title="문제 종류별" note="기간 안 접수 + 지금 처리할 신고"><BreakdownTable rows={dash.byCategory} label="종류" /></Box>
      </div>

      <Box title="담당자별 업무량" note={`처리 중은 지금 기준, 완료·평균 시간은 ${periodLabel} 기준`}>
        {dash.byAssignee.length === 0 ? <p className="rounded-lg bg-slate-50 px-3 py-6 text-center text-xs text-slate-500">담당자가 정해진 신고가 없습니다.</p> : (
          <div className="-mx-1 overflow-x-auto px-1">
            <table className="w-full min-w-[480px] text-sm">
              <thead><tr className="text-left text-[11px] text-slate-500"><th scope="col" className="pb-1.5 font-semibold">담당자</th><th scope="col" className="pb-1.5 text-right font-semibold">처리 중</th><th scope="col" className="pb-1.5 text-right font-semibold">기한 초과</th><th scope="col" className="pb-1.5 text-right font-semibold">긴급</th><th scope="col" className="pb-1.5 text-right font-semibold">완료</th><th scope="col" className="pb-1.5 text-right font-semibold">평균 처리</th></tr></thead>
              <tbody>
                {dash.byAssignee.map((row) => (
                  <tr key={row.name} className="border-t border-slate-100">
                    <th scope="row" className={`py-2 pr-2 text-left font-semibold ${row.unassigned ? "text-amber-700" : "text-slate-800"}`}>{row.name}</th>
                    <td className="py-2 text-right tabular-nums">{row.open}</td>
                    <td className={`py-2 text-right tabular-nums ${row.overdue ? "font-bold text-rose-600" : "text-slate-400"}`}>{row.overdue}</td>
                    <td className={`py-2 text-right tabular-nums ${row.urgentOpen ? "font-bold text-rose-600" : "text-slate-400"}`}>{row.urgentOpen}</td>
                    <td className="py-2 text-right tabular-nums text-slate-600">{row.unassigned ? "-" : row.completed}</td>
                    <td className="py-2 text-right tabular-nums text-slate-600">{row.unassigned ? "-" : formatDuration(row.avgHours)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Box>

      <Box title="최근 처리 기록" note="신고 처리 이력 중 최근 것">
        {dash.activity.length === 0 ? <p className="rounded-lg bg-slate-50 px-3 py-6 text-center text-xs text-slate-500">{loaded ? "아직 처리 기록이 없습니다." : "처리 기록을 받는 중입니다."}</p> : (
          <ul className="-mx-2 divide-y divide-slate-100">
            {dash.activity.map((entry, i) => (
              <li key={`${entry.reportId}-${entry.at}-${i}`}>
                <button type="button" onClick={() => onOpenReport(entry.reportId)} className="grid w-full grid-cols-[auto_minmax(0,1fr)] gap-x-3 rounded-lg px-2 py-2 text-left text-sm hover:bg-slate-50 sm:grid-cols-[7.5rem_minmax(0,1fr)_auto]">
                  <span className="text-xs tabular-nums text-slate-500">{time(entry.at)}</span>
                  <span className="min-w-0 truncate text-slate-800"><span className="text-slate-500">{entry.reportId}</span> {describeHistory({ action: entry.action as never, from: entry.from, to: entry.to })}</span>
                  <span className="col-start-2 truncate text-xs text-slate-500 sm:col-start-auto">{entry.actorName ?? (entry.actor === "reporter" ? "신고한 학생" : entry.actor === "system" ? "자동" : "")}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Box>
      <p className="text-xs text-slate-500">위험도 표시는 {Object.keys(RISK_LEVEL_MAP).join(" · ")} · 처리 기한은 접수부터 긴급 1일 · 높음 3일 · 중간 7일 · 낮음 14일</p>
    </div>
  );
}
