import React, { useEffect, useMemo, useState } from "react";
import { Search, Sparkles, Printer, RefreshCw, X, Loader2, MonitorPlay, EyeOff } from "lucide-react";
import {
  SchoolReport,
  AiSummaryResponse,
  STATUS_MAP,
  RISK_LEVEL_MAP,
  RiskLevel,
  ReportStatus,
  ISSUE_CATEGORIES,
} from "../types";
import {
  useReportFilters,
  DATE_RANGE_LABELS,
  DateRange,
} from "../hooks/useReportFilters";
import { AiSummaryModal } from "./AiSummaryModal";
import { LocationStatsPanel } from "./LocationStatsPanel";
import { useLocationStats } from "../hooks/useLocationStats";
import { buildReportHtml } from "../utils/reportDocument";
import { feedbackPending } from "../utils/feedback";
import { UPDATE_LABEL, type UpdateKind } from "../utils/reportUpdates";
import { MyReportTools } from "./MyReportTools";
import { MyImpactCard } from "./MyImpactCard";
import { KnownIssuesPanel } from "./KnownIssuesPanel";
import type { PublicNotice } from "../utils/notices";
import { shortPlannedDate } from "../utils/plannedDate";

export type ReportTab = "MINE" | "ALL";

interface ReportListViewProps {
  schoolId: string;
  allReports: SchoolReport[];
  myReports: SchoolReport[];
  isLoading: boolean;
  onRefresh: () => void;
  isRefreshing: boolean;
  onOpenReport: (report: SchoolReport) => void;
  onNavigateNewReport: () => void;
  /** 홈 카드에서 특정 탭으로 바로 들어올 때 사용 */
  initialTab?: ReportTab;
  /** 내 신고 중 마지막으로 본 뒤 바뀐 것 (신고 id → 바뀐 내용) */
  updates?: Map<string, UpdateKind[]>;
  /** 접수번호 + 확인 코드로 다른 기기의 신고를 불러온다. 실패하면 오류 문구 */
  onRecoverReport?: (reportId: string, code: string) => Promise<string | null>;
  /** "내가 바꾼 학교" 카드에 쓰는 학교 이름 */
  schoolName?: string;
  /** 학교가 걸어 둔 알려진 문제 안내 */
  notices?: PublicNotice[];
  /** 공개 현황판 열기 */
  onOpenBoard?: () => void;
}

const RISK_OPTIONS: RiskLevel[] = ["긴급", "높음", "중간", "낮음"];
const STATUS_OPTIONS = Object.keys(STATUS_MAP) as ReportStatus[];

export function ReportListView({
  schoolId,
  allReports,
  myReports,
  isLoading,
  onRefresh,
  isRefreshing,
  onOpenReport,
  onNavigateNewReport,
  initialTab = "ALL",
  updates,
  onRecoverReport,
  schoolName,
  notices = [],
  onOpenBoard,
}: ReportListViewProps) {
  const [tab, setTab] = useState<ReportTab>(initialTab);

  // 홈에서 다른 카드를 눌러 다시 들어오면 그 탭으로 맞춰 준다.
  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  // 탭은 필터보다 상위 개념이다. 탭으로 목록을 고른 뒤 그 결과에 필터를 적용한다.
  const source = tab === "MINE" ? myReports : allReports;
  const { filters, setField, reset, filtered, activeCount } = useReportFilters(source);

  /**
   * 위치별 통계는 서버가 전체 신고를 대상으로 집계한다 (§5).
   * "내 신고" 탭에서 학교 전체 통계를 보여주면 내 신고 건수처럼 읽히므로,
   * 전체 신고 탭에서만 조회한다.
   */
  // 건수만 보면 운영진이 처리 상태를 바꿨을 때 통계가 갱신되지 않는다. 마지막 수정 시각도 함께 본다.
  const statsRevision = useMemo(
    () => `${allReports.length}:${allReports.reduce((latest, r) => (r.updatedAt > latest ? r.updatedAt : latest), "")}`,
    [allReports]
  );
  const locationStats = useLocationStats(filters, tab === "ALL", schoolId, statsRevision);

  const [isSummaryOpen, setIsSummaryOpen] = useState(false);
  const [summaryData, setSummaryData] = useState<AiSummaryResponse | null>(null);
  const [isSummarizing, setIsSummarizing] = useState(false);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  /**
   * PDF·인쇄에 넣을 통계는 실제로 내보내는 목록(filtered)에서 계산한다.
   * 서버가 준 전체 통계를 그대로 쓰면 필터를 건 상태에서
   * "전체 신고 8건" 이라고 적힌 문서에 1건만 나열되는 모순이 생긴다.
   */
  const exportStats = useMemo(() => {
    const byRisk: Record<string, number> = {};
    const byCategory: Record<string, number> = {};
    const byStatus: Record<string, number> = {};
    const byLocation: Record<string, number> = {};
    let unanalyzed = 0;

    for (const r of filtered) {
      if (r.riskLevel) byRisk[r.riskLevel] = (byRisk[r.riskLevel] || 0) + 1;
      else unanalyzed += 1;
      byCategory[r.category] = (byCategory[r.category] || 0) + 1;
      byStatus[r.status] = (byStatus[r.status] || 0) + 1;
      byLocation[r.location] = (byLocation[r.location] || 0) + 1;
    }

    return { total: filtered.length, byRisk, byCategory, byStatus, byLocation, unanalyzed };
  }, [filtered]);

  /**
   * 현재 탭 목록의 등급 분포.
   * AI 가 매긴 등급을 목록 위에 요약해 보여 준다.
   * 필터(filtered)가 아니라 탭 전체(source)를 기준으로 삼아야
   * 위험도로 필터링한 뒤에도 전체 분포를 계속 볼 수 있다.
   */
  const riskCounts = useMemo(() => {
    const counts: Record<string, number> = { 긴급: 0, 높음: 0, 중간: 0, 낮음: 0 };
    let pending = 0;
    for (const r of source) {
      if (r.riskLevel) counts[r.riskLevel] = (counts[r.riskLevel] || 0) + 1;
      else pending += 1;
    }
    return { counts, pending, graded: source.length - pending };
  }, [source]);

  // 실제 데이터에 존재하는 값만 필터 옵션으로 노출한다.
  const availableCategories = useMemo(
    () => ISSUE_CATEGORIES.filter((c) => source.some((r) => r.category === c)),
    [source]
  );

  // 탭을 바꾸면 이전 탭에만 있던 카테고리가 선택된 채로 남는다.
  // 그러면 select 가 빈칸으로 보이고 목록도 비는데 이유를 알 수 없으므로 초기화한다.
  useEffect(() => {
    if (filters.category !== "ALL" && !availableCategories.includes(filters.category as never)) {
      setField("category", "ALL");
    }
  }, [availableCategories, filters.category, setField]);

  const handleAiSummary = async () => {
    if (isSummarizing) return; // 중복 요청 방지 (§22)

    setIsSummaryOpen(true);
    setIsSummarizing(true);
    setSummaryError(null);

    try {
      const res = await fetch("/api/ai/summary", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ schoolId }) });
      const json = await res.json();

      if (!res.ok || !json.ok) {
        throw new Error(json.error || "AI 요약을 생성하지 못했습니다. 잠시 후 다시 시도해주세요.");
      }
      setSummaryData(json);
    } catch (err: any) {
      setSummaryError(err.message || "AI 요약을 생성하지 못했습니다. 잠시 후 다시 시도해주세요.");
    } finally {
      setIsSummarizing(false);
    }
  };

  /**
   * 보고서만 담은 새 창을 열어 인쇄한다.
   *
   * 메인 페이지를 인쇄하면서 CSS 로 나머지를 숨기는 방식은
   * 브라우저의 :has() 지원, 숨긴 요소가 차지하는 공간, 유틸리티 우선순위에
   * 전부 의존해서 출력이 비거나 빈 페이지가 붙기 쉬웠다.
   * 새 창에는 보고서 외에 아무것도 없으므로 그런 변수가 사라진다.
   *
   * 별도 PDF 라이브러리는 쓰지 않는다. 한글 폰트를 embed 해야 해서
   * 번들이 몇 MB 늘어나는데, 브라우저 인쇄의 "PDF로 저장"이 한글을 정확히 처리한다.
   */
  const openReportWindow = () => {
    const scopeParts = [tab === "MINE" ? "내 신고" : "전체 신고"];
    if (filters.category !== "ALL") scopeParts.push(`유형 ${filters.category}`);
    if (filters.risk !== "ALL") scopeParts.push(`위험도 ${filters.risk}`);
    if (filters.status !== "ALL") scopeParts.push(`상태 ${STATUS_MAP[filters.status as ReportStatus]?.label ?? filters.status}`);
    if (filters.dateRange !== "ALL") scopeParts.push(DATE_RANGE_LABELS[filters.dateRange]);
    if (filters.search.trim()) scopeParts.push(`검색 "${filters.search.trim()}"`);

    const html = buildReportHtml({
      reports: filtered,
      schoolName: filtered[0]?.schoolName ?? "",
      stats: exportStats,
      summary: summaryData?.summary ?? null,
      scopeLabel: scopeParts.join(" · "),
      // 위치 통계는 전체 신고를 대상으로 집계된 값이다.
      // "내 신고" 를 내보내면서 학교 전체 통계를 붙이면 문서 안에서 숫자가 어긋난다.
      locations: tab === "ALL" ? locationStats.locations : null,
    });

    const win = window.open("", "_blank", "width=900,height=1000");
    if (!win) {
      setExportError("팝업이 차단되어 보고서를 열 수 없습니다. 브라우저의 팝업 차단을 해제한 뒤 다시 시도해주세요.");
      return;
    }

    setExportError(null);
    win.document.open();
    win.document.write(html);
    win.document.close();

    /*
     * 인쇄 대화상자를 띄운다.
     *
     * document.close() 이후 load 이벤트가 이미 끝났을 수 있다.
     * 그 상태에서 onload 만 걸어 두면 콜백이 영영 불리지 않아
     * 창만 열리고 인쇄창이 뜨지 않는다 — PDF 가 안 나오는 것처럼 보이는 원인이다.
     * 그래서 readyState 를 먼저 확인하고, 아직이면 load 를 기다린다.
     */
    const startPrint = () => {
      try {
        win.focus();
        win.print();
      } catch {
        // 사용자가 창을 먼저 닫은 경우 등 — 조용히 넘어간다.
      }
    };

    if (win.document.readyState === "complete") {
      startPrint();
    } else {
      win.addEventListener("load", startPrint, { once: true });
      // load 가 끝내 오지 않는 브라우저를 대비한 보정.
      win.setTimeout(startPrint, 800);
    }
  };

  const tabButton = (value: ReportTab, label: string, count: number, fresh = 0) => {
    const active = tab === value;
    return (
      <button
        type="button"
        onClick={() => setTab(value)}
        aria-current={active ? "page" : undefined}
        className={`inline-flex items-center gap-1.5 px-1 pb-3 pt-1 mr-6 text-base font-bold border-b-[3px] transition cursor-pointer whitespace-nowrap ${
          active
            ? "border-blue-600 text-slate-900"
            : "border-transparent text-slate-500 hover:text-slate-800"
        }`}
      >
        <span>{label}</span>
        <span className={`tabular-nums ${active ? "text-blue-500" : "text-slate-400"}`}>{count}</span>
        {fresh > 0 && <span className="text-xs font-bold text-rose-600">새 소식 {fresh}</span>}
      </button>
    );
  };

  return (
    <div className="space-y-5">
      <div className="print:hidden">
        <h1 className="text-[28px] leading-snug text-slate-900 sm:text-[32px]">신고 목록</h1>
        <p className="mt-1 text-[15px] text-slate-600">우리 학교에 들어온 신고와 처리 상황이에요. 누르면 자세히 볼 수 있어요.</p>
      </div>

      {notices.length > 0 && <div className="print:hidden"><KnownIssuesPanel notices={notices} /></div>}

      {/* 탭 + 액션 버튼 */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3 border-b border-slate-200 print:hidden">
        <div className="flex items-center overflow-x-auto">
          {tabButton("MINE", "내 신고", myReports.length, updates?.size ?? 0)}
          {tabButton("ALL", "전체 신고", allReports.length)}
        </div>

        <div className="flex flex-wrap items-center gap-2 pb-2">
          <button
            type="button"
            onClick={handleAiSummary}
            disabled={isSummarizing}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-800 hover:border-slate-400 transition cursor-pointer disabled:opacity-50"
          >
            {isSummarizing ? (
              <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
            ) : (
              <Sparkles className="h-4 w-4 text-blue-600" />
            )}
            <span>AI 요약</span>
          </button>
          <button
            type="button"
            onClick={openReportWindow}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-800 hover:border-slate-400 transition cursor-pointer"
          >
            <Printer className="h-4 w-4 text-slate-500" />
            <span>PDF·인쇄</span>
          </button>
          {onOpenBoard && (
            <button
              type="button"
              onClick={onOpenBoard}
              title="현관 TV·게시판에 띄워 두는 큰 화면"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-800 hover:border-slate-400 transition cursor-pointer"
            >
              <MonitorPlay className="h-4 w-4 text-slate-500" />
              <span>현황판</span>
            </button>
          )}
          <button
            type="button"
            onClick={onRefresh}
            disabled={isRefreshing}
            aria-label="새로고침"
            className="p-2 rounded-xl border border-slate-300 bg-white text-slate-500 hover:border-slate-400 transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${isRefreshing ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* 필터 */}
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <div className="relative flex-1 min-w-[180px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <input
            type="search"
            value={filters.search}
            onChange={(e) => setField("search", e.target.value)}
            placeholder="접수번호, 위치, 내용 검색"
            className="h-10 w-full rounded-xl border border-slate-300 pl-9 pr-3 text-sm outline-none transition"
          />
        </div>

        <select
          value={filters.category}
          onChange={(e) => setField("category", e.target.value)}
          aria-label="카테고리 필터"
          className="h-10 rounded-xl border border-slate-300 px-3 text-sm bg-white cursor-pointer"
        >
          <option value="ALL">전체 유형</option>
          {availableCategories.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>

        <select
          value={filters.risk}
          onChange={(e) => setField("risk", e.target.value)}
          aria-label="위험도 필터"
          className="h-10 rounded-xl border border-slate-300 px-3 text-sm bg-white cursor-pointer"
        >
          <option value="ALL">전체 위험도</option>
          {RISK_OPTIONS.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>

        <select
          value={filters.status}
          onChange={(e) => setField("status", e.target.value)}
          aria-label="처리 상태 필터"
          className="h-10 rounded-xl border border-slate-300 px-3 text-sm bg-white cursor-pointer"
        >
          <option value="ALL">전체 상태</option>
          {STATUS_OPTIONS.map((s) => (
            <option key={s} value={s}>
              {STATUS_MAP[s].label}
            </option>
          ))}
        </select>

        <select
          value={filters.dateRange}
          onChange={(e) => setField("dateRange", e.target.value as DateRange)}
          aria-label="기간 필터"
          className="h-10 rounded-xl border border-slate-300 px-3 text-sm bg-white cursor-pointer"
        >
          {(Object.keys(DATE_RANGE_LABELS) as DateRange[]).map((d) => (
            <option key={d} value={d}>
              {DATE_RANGE_LABELS[d]}
            </option>
          ))}
        </select>

        {activeCount > 0 && (
          <button
            type="button"
            onClick={reset}
            className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl text-sm font-semibold text-slate-500 hover:text-slate-800 transition cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
            <span>필터 해제 ({activeCount})</span>
          </button>
        )}
      </div>

      {/* AI 위험도 등급 분포 — 누르면 해당 등급으로 필터링된다 */}
      {source.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 print:hidden">
          <span className="mr-1 text-xs font-semibold text-slate-500">위험도</span>

          {RISK_OPTIONS.map((lvl) => {
            const n = riskCounts.counts[lvl] ?? 0;
            const active = filters.risk === lvl;
            const c = RISK_LEVEL_MAP[lvl];
            return (
              <button
                key={lvl}
                type="button"
                onClick={() => setField("risk", active ? "ALL" : lvl)}
                aria-pressed={active}
                disabled={n === 0}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-semibold transition cursor-pointer disabled:opacity-40 disabled:cursor-default ${
                  active ? "bg-white border-slate-400 text-slate-900" : "border-transparent text-slate-600 hover:bg-white"
                }`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${c.dotClass}`} />
                <span>{lvl}</span>
                <span className="font-mono tabular-nums">{n}</span>
              </button>
            );
          })}

          {riskCounts.pending > 0 && (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-dashed border-slate-300 bg-slate-50 text-[11px] text-slate-500">
              <Loader2 className="h-3 w-3 animate-spin" />
              <span>분석 중</span>
              <span className="font-mono tabular-nums">{riskCounts.pending}</span>
            </span>
          )}
        </div>
      )}

      {tab === "MINE" && (
        <MyImpactCard schoolName={schoolName ?? allReports[0]?.schoolName ?? ""} myReports={myReports} allReports={allReports} />
      )}

      {tab === "MINE" && onRecoverReport && (
        <MyReportTools onRecover={onRecoverReport} myReportCount={myReports.length} />
      )}

      {/* 위치별 신고 현황 — 위의 필터가 그대로 반영된다 (§6) */}
      {tab === "ALL" && (
        <LocationStatsPanel
          stats={locationStats}
          hasFilters={activeCount > 0}
          rangeLabel={DATE_RANGE_LABELS[filters.dateRange]}
        />
      )}

      {exportError && (
        <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2 print:hidden">
          {exportError}
        </p>
      )}

      {/* 목록 */}
      <div className="print:hidden">
        {isLoading ? (
          <div className="py-16 text-center text-sm text-slate-500">불러오는 중…</div>
        ) : filtered.length === 0 ? (
          <EmptyState
            tab={tab}
            hasFilters={activeCount > 0}
            onReset={reset}
            onNavigateNewReport={onNavigateNewReport}
          />
        ) : (
          <ul className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white">
            {filtered.map((r) => {
              const statusInfo = r.moderationStatus === "held" ? null : STATUS_MAP[r.status] || STATUS_MAP.pending;
              const news = updates?.get(r.id);
              return (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => onOpenReport(r)}
                  className="flex w-full items-start gap-3.5 px-4 py-4 text-left transition hover:bg-slate-50 sm:px-5"
                >
                  <span className={`mt-[7px] h-2.5 w-2.5 shrink-0 rounded-full ${statusInfo ? statusInfo.dotClass : "bg-amber-400"}`} aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2">
                      <span className="truncate text-[15px] font-bold text-slate-900">{r.title || `${r.location} ${r.category}`}</span>
                      {news && <span className="shrink-0 text-xs font-bold text-rose-600">새 소식 · {news.map((kind) => UPDATE_LABEL[kind]).join(" · ")}</span>}
                    </span>
                    <span className="mt-0.5 block truncate text-sm text-slate-600">{r.description}</span>
                    <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                      <span>{[r.locationType || r.location, r.locationDetail, r.buildingName, r.floor, r.department, r.grade ? `${r.grade}학년` : null, r.className, r.roomName].filter(Boolean).join(" · ")}</span>
                      <span className="text-slate-300">·</span>
                      <span>{r.category}</span>
                      <span className="text-slate-300">·</span>
                      <span>{new Date(r.createdAt).toLocaleDateString("ko-KR")}</span>
                      <RiskChip level={r.riskLevel ?? null} score={r.riskScore} />
                      {r.isMine && <span className="font-semibold text-blue-700">내 신고</span>}
                      {r.mergedInto && <span className="font-semibold text-slate-600">다른 신고와 합쳐짐</span>}
                      {r.visibility === "private" && <span className="inline-flex items-center gap-1 font-semibold text-slate-600"><EyeOff className="h-3 w-3" />학교만 보기</span>}
                      {r.source === "inspection" && <span className="font-semibold text-teal-700">학교 점검에서 찾음</span>}
                      {r.plannedDate && r.status !== "completed" && <span className="font-semibold text-cyan-800">{shortPlannedDate(r.plannedDate)} 고칠 예정</span>}
                      {(r.resolutionPhotos?.length ?? 0) > 0 && <span className="font-semibold text-emerald-700">고친 뒤 사진</span>}
                      {(r.meTooCount ?? 0) > 0 && <span className="font-semibold text-rose-600">나도 겪었어요 {r.meTooCount}</span>}
                      {r.isMine && r.reporterReply && <span className="font-semibold text-indigo-700">학교 답변 있음</span>}
                      {r.isMine && feedbackPending(r) && <span className="font-semibold text-emerald-700">해결됐는지 알려주세요</span>}
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    <StatusChip status={r.status} moderationStatus={r.moderationStatus} />
                    <span className="mt-1 hidden font-mono text-[11px] text-slate-400 sm:block">{r.id}</span>
                  </span>
                </button>
              </li>
              );
            })}
          </ul>
        )}
      </div>

      <AiSummaryModal
        isOpen={isSummaryOpen}
        onClose={() => setIsSummaryOpen(false)}
        data={summaryData}
        isLoading={isSummarizing}
        error={summaryError}
      />

    </div>
  );
}

function StatusChip({ status, moderationStatus }: { status: ReportStatus; moderationStatus?: SchoolReport["moderationStatus"] }) {
  if (moderationStatus === "held") return <span className="text-xs font-semibold text-amber-700">검토 대기</span>;
  const c = STATUS_MAP[status] || STATUS_MAP.pending;
  return <span className={`text-xs font-semibold ${c.textColor}`}>{c.label}</span>;
}

/**
 * 위험도 칩.
 *
 * 등급이 아직 없을 때 아무것도 그리지 않으면 기능이 없는 것처럼 보인다.
 * 접수 직후에는 AI 채점이 끝나지 않았을 수 있으므로 "분석 중" 을 명시한다.
 */
function RiskChip({ level, score }: { level: RiskLevel | null; score?: number | null }) {
  if (!level) {
    return (
      <span className="inline-flex items-center gap-1 text-slate-400">
        <span className="text-slate-300">·</span>
        <Loader2 className="h-3 w-3 animate-spin" />
        위험도 분석 중
      </span>
    );
  }
  const c = RISK_LEVEL_MAP[level];
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="text-slate-300">·</span>
      <span className={`h-1.5 w-1.5 rounded-full ${c.dotClass}`} />
      <span className={`font-semibold ${c.textColor}`}>위험도 {level}</span>
      {typeof score === "number" && <span className="tabular-nums text-slate-400">{score}</span>}
    </span>
  );
}

function EmptyState({
  tab,
  hasFilters,
  onReset,
  onNavigateNewReport,
}: {
  tab: ReportTab;
  hasFilters: boolean;
  onReset: () => void;
  onNavigateNewReport: () => void;
}) {
  if (hasFilters) {
    return (
      <div className="py-16 text-center space-y-3">
        
        <p className="text-sm text-slate-600">조건에 맞는 신고가 없습니다.</p>
        <button
          type="button"
          onClick={onReset}
          className="text-xs font-semibold text-blue-700 hover:underline cursor-pointer"
        >
          필터 초기화
        </button>
      </div>
    );
  }

  if (tab === "MINE") {
    return (
      <div className="py-16 text-center space-y-3">
        
        <p className="font-hand text-2xl text-slate-600">이 기기에서 보낸 신고가 아직 없어요</p>
        <p className="text-xs text-slate-500 leading-relaxed max-w-xs mx-auto">
          학교에서 불편하거나 개선이 필요한 문제를 발견했다면 신고를 등록해주세요. 다른 기기에서 접수했다면 위의 "신고 불러오기" 를 이용하세요.
        </p>
        <button
          type="button"
          onClick={onNavigateNewReport}
          className="inline-flex items-center px-5 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold hover:bg-blue-700 transition cursor-pointer"
        >
          신고하기
        </button>
      </div>
    );
  }

  return (
    <div className="py-16 text-center space-y-3">
      
      <p className="font-hand text-2xl text-slate-600">아직 들어온 신고가 없어요</p>
      <button
        type="button"
        onClick={onNavigateNewReport}
        className="inline-flex items-center px-5 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-bold hover:bg-blue-700 transition cursor-pointer"
      >
        신고하기
      </button>
    </div>
  );
}

