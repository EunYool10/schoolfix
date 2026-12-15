/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState, useEffect, useCallback, useMemo, useRef, Suspense } from "react";
import { Header } from "./components/Header";
import { UserHomeLandingView } from "./components/UserHomeLandingView";
import type { SubmitReportPayload, SubmitReportResult } from "./components/StudentReportView";
import { SchoolSelectionView } from "./components/SchoolSelectionView";
import type { PolicySection } from "./components/ServicePolicyDialog";
import { UnsavedChangesModal } from "./components/UnsavedChangesModal";
import { School, SchoolLocation, SchoolLocationType, SchoolReport } from "./types";
import { CheckCircle2, AlertCircle, Loader2 } from "lucide-react";

/*
 * 첫 화면(학교 선택·홈)에 필요 없는 화면은 들어갈 때 불러온다.
 * 학생 대부분은 신고하기·신고 목록만 쓰고, 운영진 화면과 통계 차트는 받을 필요가 없다.
 */
const loadStudentReportView = () => import("./components/StudentReportView").then((m) => m.StudentReportView);
const loadReportListView = () => import("./components/ReportListView").then((m) => m.ReportListView);
const loadReportDetailModal = () => import("./components/ReportDetailModal").then((m) => m.ReportDetailModal);
const StudentReportView = lazyScreen(loadStudentReportView);
const ReportListView = lazyScreen(loadReportListView);
const ReportDetailModal = lazyScreen(loadReportDetailModal);
const StaffPortal = lazyScreen(() => import("./components/StaffPortal").then((m) => m.StaffPortal));
const StatusBoardView = lazyScreen(() => import("./components/StatusBoardView").then((m) => m.StatusBoardView));
const AllSchoolsBoardView = lazyScreen(() => import("./components/StatusBoardView").then((m) => m.AllSchoolsBoardView));
const ServicePolicyDialog = lazyScreen(() => import("./components/ServicePolicyDialog").then((m) => m.ServicePolicyDialog));
const CreditsDialog = lazyScreen(() => import("./components/CreditsDialog").then((m) => m.CreditsDialog));

function ScreenLoading() {
  return <div className="py-20 text-center text-sm text-slate-500"><Loader2 className="inline h-5 w-5 animate-spin" /> 불러오는 중</div>;
}
/**
 * 익명 소유 토큰·기기 토큰 저장소.
 *
 * 로그인이 없으므로 "내 신고"는 신고 등록 시 서버가 발급한 토큰으로 식별한다.
 * userId 를 임의로 만들지 않으며(§9), 브라우저에는 원본 토큰만, 서버 DB 에는 해시만 존재한다.
 */
import { getDeviceToken, loadOwnerTokens, saveOwnerToken, saveRecoveryCode } from "./utils/clientTokens";
import { changesSince, loadSeen, markSeen, rememberNew, type UpdateKind } from "./utils/reportUpdates";
import { syncPush } from "./utils/push";
import { lazyScreen } from "./utils/lazyScreen";
import type { PublicNotice } from "./utils/notices";

type View = "SCHOOL_SELECT" | "HOME" | "NEW_REPORT" | "REPORTS" | "STAFF" | "BOARD" | "BOARD_ALL";

interface ToastState {
  id: string;
  type: "success" | "error" | "info";
  message: string;
}

export default function App() {
  const [view, setView] = useState<View>("HOME");
  const [schools, setSchools] = useState<School[]>([]);
  const [selectedSchool, setSelectedSchool] = useState<School | null>(null);
  const [policySection, setPolicySection] = useState<PolicySection | null>(null);
  const [creditsOpen, setCreditsOpen] = useState(false);
  const closeCredits = useCallback(() => setCreditsOpen(false), []);
  const [schoolLocations, setSchoolLocations] = useState<SchoolLocation[]>([]);
  const [schoolLocationTypes, setSchoolLocationTypes] = useState<SchoolLocationType[]>([]);
  const [schoolLocationsLoading, setSchoolLocationsLoading] = useState(false);
  const [schoolLocationsError, setSchoolLocationsError] = useState("");
  const [schoolLoading, setSchoolLoading] = useState(true);
  const [schoolError, setSchoolError] = useState("");
  const [reportsTab, setReportsTab] = useState<"MINE" | "ALL">("ALL");
  /** 알림을 누르고 들어와 열어야 할 신고 (/?view=report&id=…) */
  const [pendingReportId, setPendingReportId] = useState<string | null>(null);
  /** 담당 알림을 누르고 들어와 운영진 화면에서 열어야 할 신고 (/?view=staff&report=…) */
  const [pendingStaffReportId, setPendingStaffReportId] = useState<string | null>(null);
  /** 아침 요약을 누르고 들어와 열어야 할 운영진 탭 (/?view=staff&tab=mine) */
  const [pendingStaffTab, setPendingStaffTab] = useState<string | null>(null);
  const clearPendingStaffReport = useCallback(() => { setPendingStaffReportId(null); setPendingStaffTab(null); }, []);
  /** 학교가 걸어 둔 알려진 문제 안내 */
  const [notices, setNotices] = useState<PublicNotice[]>([]);
  const riskRefreshAttempts = useRef(0);
  const riskRefreshSchoolId = useRef("");

  const [reports, setReports] = useState<SchoolReport[]>([]);
  const [myReports, setMyReports] = useState<SchoolReport[]>([]);

  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const [detailReport, setDetailReport] = useState<SchoolReport | null>(null);

  const [isFormDirty, setIsFormDirty] = useState(false);
  const [pendingView, setPendingView] = useState<View | null>(null);

  const [toasts, setToasts] = useState<ToastState[]>([]);

  const showToast = useCallback((type: ToastState["type"], message: string) => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts((prev) => [...prev, { id, type, message }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 4000);
  }, []);

  // 학교를 바꾼 뒤 늦게 도착한 이전 학교의 응답이 새 학교 목록을 덮어쓰지 않도록,
  // 응답을 반영하기 전에 지금 선택된 학교와 같은지 확인한다.
  const currentSchoolIdRef = useRef<string | null>(null);
  currentSchoolIdRef.current = selectedSchool?.id ?? null;

  /** 전체 신고 + 서버 계산 통계 */
  const fetchReports = useCallback(async (silent = false) => {
    if (!selectedSchool) { setIsLoading(false); return; }
    const schoolId = selectedSchool.id;
    if (!silent) setIsLoading(true);
    setIsRefreshing(true);
    try {
      const res = await fetch(`/api/reports?schoolId=${encodeURIComponent(schoolId)}`);
      if (!res.ok) throw new Error("신고 목록을 불러오지 못했습니다.");
      const json = await res.json();
      if (currentSchoolIdRef.current !== schoolId) return;
      if (json.ok) {
        setReports(json.data || []);
      }
    } catch (err) {
      if (currentSchoolIdRef.current !== schoolId) return;
      console.error(err);
      showToast("error", "신고 목록을 불러오지 못했습니다.");
    } finally {
      if (currentSchoolIdRef.current === schoolId) {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    }
  }, [showToast, selectedSchool]);

  /** 내 신고 — 브라우저에 보관된 토큰으로 조회 */
  const fetchMyReports = useCallback(async () => {
    if (!selectedSchool) { setMyReports([]); return; }
    const tokens = loadOwnerTokens();
    if (tokens.length === 0) {
      setMyReports([]);
      return;
    }
    try {
      const res = await fetch("/api/reports/mine", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tokens, schoolId: selectedSchool.id }),
      });
      const json = await res.json();
      if (currentSchoolIdRef.current !== selectedSchool.id) return;
      if (json.ok) setMyReports(json.data || []);
    } catch (err) {
      console.error("내 신고를 불러오지 못했습니다.", err);
    }
  }, [selectedSchool]);

  const loadSchoolCatalog = useCallback(async () => {
    setSchoolLoading(true); setSchoolError("");
    try {
      const response = await fetch("/api/schools");
      const json = await response.json();
      if (!response.ok || !json.ok) throw new Error("지원 학교 목록을 불러오지 못했습니다.");
      const available = (Array.isArray(json.data) ? json.data : []) as School[];
      setSchools(available);
      // 매번 먼저 학교 선택 화면에서 선택을 확인한 뒤 서비스에 입장합니다.
      // 마지막 학교는 선택 화면에서 미리 선택해 두어 재방문도 빠르게 합니다.
      let savedId = "";
      try { savedId = localStorage.getItem("schoolfix_selected_school_v1") || ""; } catch { /* selection can still be made for this session */ }
      if (!available.some((school) => school.id === savedId)) {
        try { localStorage.removeItem("schoolfix_selected_school_v1"); } catch { /* selection starts fresh */ }
      }
      // 학생 알림을 누르고 들어온 경우 학교 선택을 건너뛴다.
      //  /?view=mine&school=…          → 내 신고
      //  /?view=report&id=…&school=…   → 그 신고 상세 ("진짜 고쳐졌나요?" 알림)
      const params = new URLSearchParams(window.location.search);
      const linkView = params.get("view");
      const linkedSchool = linkView === "mine" || linkView === "report" || linkView === "staff" || linkView === "board" ? available.find((school) => school.id === params.get("school")) : undefined;
      const linkedReportId = linkView === "report" ? params.get("id") : null;
      //  /?view=board&school=all → 전체 학교 현황판.
      if (linkView === "board" && params.get("school") === "all") {
        setView("BOARD_ALL");
        return;
      }
      //  /?view=board&school=…  → 공개 현황판. TV 에 띄워 두고 새로고침해도 그대로이도록 주소를 남긴다.
      if (linkedSchool && linkView === "board") {
        setSelectedSchool(linkedSchool);
        setView("BOARD");
        return;
      }
      if (params.has("view")) window.history.replaceState(null, "", window.location.pathname);
      //  /?view=staff&school=…&report=…  → 운영진 화면에서 그 신고 (담당 알림)
      //  /?view=staff&school=…&tab=mine   → 운영진 화면 "내 담당" 탭 (아침 요약)
      if (linkedSchool && linkView === "staff") {
        setSelectedSchool(linkedSchool);
        try { localStorage.setItem("schoolfix_selected_school_v1", linkedSchool.id); } catch { /* school remains selected in memory */ }
        const staffReportId = params.get("report");
        if (staffReportId && /^REP-\d{8}-\d{4,}$/.test(staffReportId)) setPendingStaffReportId(staffReportId);
        if (params.get("tab") === "mine") setPendingStaffTab("mine");
        setView("STAFF");
        return;
      }
      if (linkedSchool) {
        setSelectedSchool(linkedSchool);
        try { localStorage.setItem("schoolfix_selected_school_v1", linkedSchool.id); } catch { /* school remains selected in memory */ }
        setReportsTab(linkedReportId ? "ALL" : "MINE");
        if (linkedReportId && /^REP-\d{8}-\d{4,}$/.test(linkedReportId)) setPendingReportId(linkedReportId);
        setView("REPORTS");
        return;
      }
      setSelectedSchool(null);
      setView("SCHOOL_SELECT");
    } catch (error) { setSchoolError(error instanceof Error ? error.message : "지원 학교 목록을 불러오지 못했습니다."); }
    finally { setSchoolLoading(false); }
  }, []);

  useEffect(() => { void loadSchoolCatalog(); }, [loadSchoolCatalog]);

  // 첫 화면을 그린 뒤 한가할 때 학생이 자주 여는 화면 코드를 미리 받아 둔다. 누를 때 기다리지 않게 한다.
  useEffect(() => {
    const warm = () => {
      for (const load of [loadStudentReportView, loadReportListView, loadReportDetailModal]) load().catch(() => undefined);
    };
    // Safari 는 requestIdleCallback 이 없다.
    const requestIdle = window.requestIdleCallback as typeof window.requestIdleCallback | undefined;
    if (requestIdle) {
      const id = requestIdle(warm, { timeout: 4000 });
      return () => window.cancelIdleCallback(id);
    }
    const timer = window.setTimeout(warm, 2500);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!selectedSchool) { setSchoolLocations([]); setSchoolLocationTypes([]); return; }
    let cancelled = false;
    setSchoolLocationsLoading(true); setSchoolLocationsError(""); setSchoolLocations([]);
    fetch(`/api/schools/${encodeURIComponent(selectedSchool.id)}/locations`).then(async (response) => {
      const json = await response.json();
      if (!response.ok || !json.ok) throw new Error("학교 위치 정보를 불러오지 못했습니다.");
      if (!cancelled) { setSchoolLocations(Array.isArray(json.data) ? json.data : []); setSchoolLocationTypes(Array.isArray(json.locationTypes) ? json.locationTypes : []); }
    }).catch((error) => { if (!cancelled) { setSchoolLocations([]); setSchoolLocationTypes([]); setSchoolLocationsError(error instanceof Error ? error.message : "학교 위치 정보를 불러오지 못했습니다."); } }).finally(() => { if (!cancelled) setSchoolLocationsLoading(false); });
    return () => { cancelled = true; };
  }, [selectedSchool]);

  /** 알려진 문제 안내 — 실패해도 신고는 그대로 할 수 있으니 조용히 넘어간다. */
  const fetchNotices = useCallback(async () => {
    if (!selectedSchool) { setNotices([]); return; }
    const schoolId = selectedSchool.id;
    try {
      const res = await fetch(`/api/schools/${encodeURIComponent(schoolId)}/notices`);
      const json = await res.json();
      if (currentSchoolIdRef.current === schoolId && json.ok) setNotices(Array.isArray(json.data) ? json.data : []);
    } catch { /* keep the last notices */ }
  }, [selectedSchool]);

  useEffect(() => {
    fetchReports();
    fetchMyReports();
    void fetchNotices();
  }, [fetchReports, fetchMyReports, fetchNotices]);

  /**
   * 위험도 채점은 서버가 백그라운드로 돌린다.
   * 접수 직후나 서버 재시작 직후에는 아직 등급이 없는 신고가 남아 있는데,
   * 사용자가 새로고침을 눌러야만 등급이 나타나면 기능이 동작하지 않는 것처럼 보인다.
   * 그래서 미채점 건이 있는 동안만 주기적으로 다시 받아온다.
   * 무한히 돌지 않도록 시도 횟수를 제한한다.
   */
  useEffect(() => {
    const pending = reports.filter((r) => !r.riskLevel).length;
    

    if (!selectedSchool || pending === 0) { riskRefreshAttempts.current = 0; riskRefreshSchoolId.current = selectedSchool?.id || ""; return; } if (riskRefreshSchoolId.current !== selectedSchool.id) { riskRefreshSchoolId.current = selectedSchool.id; riskRefreshAttempts.current = 0; } if (riskRefreshAttempts.current >= 10) return;
    const timer = setInterval(() => {
      riskRefreshAttempts.current += 1;
      if (riskRefreshAttempts.current > 10) {
        clearInterval(timer);
        return;
      }
      fetchReports(true);
      fetchMyReports();
    }, 6000);

    return () => clearInterval(timer);
  }, [reports, fetchReports, fetchMyReports, selectedSchool]);

  const refreshAll = useCallback(() => {
    fetchReports(true);
    fetchMyReports();
    void fetchNotices();
  }, [fetchReports, fetchMyReports, fetchNotices]);

  /** 신고 등록 */
  const handleSubmitReport = async (data: SubmitReportPayload): Promise<SubmitReportResult> => {
    setIsSubmitting(true);
    try {
      const res = await fetch("/api/reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...data, schoolId: selectedSchool?.id, deviceToken: getDeviceToken() }),
      });
      const json = await res.json();

      if (!res.ok || !json.ok) {
        /*
         * 서버가 "조금 더 알려달라"고 답한 경우(422).
         * 오류가 아니라 대화의 한 단계이므로 토스트로 실패를 알리지 않고
         * 질문을 그대로 신고 폼에 돌려준다 (§8, §19).
         */
        if (res.status === 422 && json.status === "needs_more_information" && json.question) {
          return {
            success: false as const,
            needsMoreInfo: true as const,
            question: json.question as string,
            sessionId: json.sessionId as string,
          };
        }
        return { success: false as const, error: json.error || "신고를 저장하지 못했습니다." };
      }

      // 서버가 발급한 소유 토큰을 저장해야 "내 신고"에서 다시 찾을 수 있다.
      if (json.ownerToken) saveOwnerToken(json.ownerToken);
      if (json.recoveryCode) saveRecoveryCode(json.data.id, json.recoveryCode);
      // 알림을 켜 둔 기기라면 새 신고도 알림을 받도록 다시 등록한다.
      void syncPush();

      showToast(json.heldForReview ? "info" : "success", json.heldForReview ? `신고가 운영진 검토 대기 상태입니다 (접수번호: ${json.data.id})` : `신고가 접수되었습니다 (접수번호: ${json.data.id})`);
      if (json.masked) {
        // 사용자가 모르게 내용이 바뀌면 안 되므로 반드시 알린다.
        showToast(
          "info",
          `부적절한 표현 ${json.maskedCount}곳이 자동으로 가려졌습니다.`
        );
      }
      refreshAll();
      return { success: true as const, report: json.data as SchoolReport, heldForReview: Boolean(json.heldForReview), recoveryCode: typeof json.recoveryCode === "string" ? json.recoveryCode : null };
    } catch (err: any) {
      const message = err?.message || "신고를 저장하지 못했습니다.";
      showToast("error", message);
      return { success: false as const, error: message };
    } finally {
      setIsSubmitting(false);
    }
  };

  /** 다른 기기에서 접수한 신고를 접수번호 + 확인 코드로 이 기기에 연결한다. 실패하면 오류 문구 */
  const handleRecoverReport = async (reportId: string, code: string): Promise<string | null> => {
    if (!selectedSchool) return "학교를 먼저 선택해주세요.";
    try {
      const res = await fetch("/api/reports/recover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ schoolId: selectedSchool.id, reportId, code }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) return json.error || "신고를 불러오지 못했습니다.";
      saveOwnerToken(json.ownerToken);
      const raw = code.toUpperCase().replace(/[\s-]/g, "");
      saveRecoveryCode(json.data.id, `${raw.slice(0, 5)}-${raw.slice(5)}`);
      void syncPush();
      await fetchMyReports();
      return null;
    } catch {
      return "신고를 불러오지 못했습니다. 잠시 후 다시 시도해주세요.";
    }
  };


  /** 작성 중 이탈 경고 */
  const requestView = (next: View) => {
    if (view === next) return;
    if (view === "NEW_REPORT" && isFormDirty) {
      setPendingView(next);
      return;
    }
    setView(next);
  };

  const selectSchool = (school: School) => {
    setSelectedSchool(school);
    setSchoolLocationsLoading(true);
    setSchoolLocationsError("");
    setSchoolLocations([]); setSchoolLocationTypes([]);
    setReports([]); setMyReports([]); setIsLoading(true);
    try { localStorage.setItem("schoolfix_selected_school_v1", school.id); } catch { /* school remains selected in memory */ }
    setView("HOME");
    setIsFormDirty(false);
  };

  const myReportsById = useMemo(() => new Map(myReports.map((r) => [r.id, r])), [myReports]);

  /**
   * 내 신고 새 소식 — 마지막으로 열어 본 뒤 상태가 바뀌었거나 학교 답변이 달린 신고.
   * 무엇을 봤는지는 이 브라우저에만 기억한다(utils/reportUpdates).
   */
  const [seenVersion, setSeenVersion] = useState(0);
  useEffect(() => {
    if (rememberNew(myReports)) setSeenVersion((v) => v + 1);
  }, [myReports]);
  const myUpdates = useMemo(() => {
    void seenVersion;
    const seen = loadSeen();
    const updates = new Map<string, UpdateKind[]>();
    for (const r of myReports) {
      const kinds = changesSince(seen[r.id], r);
      if (kinds.length) updates.set(r.id, kinds);
    }
    return updates;
  }, [myReports, seenVersion]);

  /** 신고 상세 열기. 내 신고라면 새 소식을 확인한 것으로 기억한다. */
  const openReport = (report: SchoolReport) => {
    setDetailReport(report);
    const mine = myReportsById.get(report.id);
    if (mine) {
      markSeen(mine);
      setSeenVersion((v) => v + 1);
    }
  };

  // 전체 목록에도 "내 신고" 표시를 붙여 준다.
  // 내 신고에만 있는 정보(학교 답변·만족도 응답)도 함께 보이도록 내 신고 쪽 데이터로 바꿔 끼운다.
  const allReportsMarked = useMemo(
    () => reports.map((r) => {
      const mine = myReportsById.get(r.id);
      return mine ? { ...r, ...mine, isMine: true } : r;
    }),
    [reports, myReportsById]
  );

  // 알림으로 들어온 신고는 목록을 받은 뒤 상세 창으로 연다.
  useEffect(() => {
    if (!pendingReportId) return;
    const found = allReportsMarked.find((report) => report.id === pendingReportId);
    if (!found) return;
    setPendingReportId(null);
    openReport(found);
  }, [pendingReportId, allReportsMarked]);

  /** 상세 창에서 공감·만족도 응답으로 신고가 바뀌었을 때 */
  const handleReportUpdated = (updated: SchoolReport) => {
    setDetailReport(updated);
    // 내가 보낸 만족도 응답으로 상태가 바뀐 것은 새 소식이 아니다.
    if (updated.isMine) {
      markSeen(updated);
      setSeenVersion((v) => v + 1);
    }
    refreshAll();
  };

  // 현황판에서 브라우저 뒤로 가기를 누르면 신고 목록으로 돌아간다.
  useEffect(() => {
    if (view !== "BOARD") return;
    const onPop = () => setView("REPORTS");
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [view]);

  /** 공개 현황판 열기 — 주소를 바꿔 두어 그대로 복사해 TV 에 띄울 수 있게 한다. */
  const openBoard = () => {
    if (!selectedSchool) return;
    window.history.pushState(null, "", `/?view=board&school=${encodeURIComponent(selectedSchool.id)}`);
    setView("BOARD");
  };
  const exitBoard = () => {
    window.history.replaceState(null, "", window.location.pathname);
    setView("REPORTS");
  };

  // 현황판은 머리글·바닥글 없이 화면 전체를 쓴다(현관 TV·게시판 모니터용).
  if (view === "BOARD_ALL") {
    return (
      <Suspense fallback={<ScreenLoading />}>
        <AllSchoolsBoardView
          weatherSchoolId={schools[0]?.id ?? ""}
          onExit={() => { window.history.replaceState(null, "", window.location.pathname); setView("SCHOOL_SELECT"); }}
        />
      </Suspense>
    );
  }
  if (view === "BOARD" && selectedSchool) {
    return (
      <Suspense fallback={<ScreenLoading />}>
        <StatusBoardView schoolId={selectedSchool.id} schoolName={selectedSchool.schoolName} reports={reports} notices={notices} onRefresh={refreshAll} onExit={exitBoard} />
      </Suspense>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-paper font-sans antialiased text-slate-900">
      {/* 토스트 */}
      <div className="fixed top-20 right-4 left-4 z-50 mx-auto flex max-w-sm flex-col gap-2 pointer-events-none sm:left-auto print:hidden">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className="pointer-events-auto flex items-start gap-2.5 rounded-2xl bg-slate-900 px-4 py-3.5 text-sm text-white shadow-[0_8px_24px_rgba(36,33,29,0.18)]"
          >
            {toast.type === "success" ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-300 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="h-4 w-4 text-rose-300 shrink-0 mt-0.5" />
            )}
            <span className="font-medium leading-snug">{toast.message}</span>
          </div>
        ))}
      </div>

      {selectedSchool && view !== "SCHOOL_SELECT" && <Header view={view === "BOARD" ? null : view} onNavigate={requestView} updatesCount={myUpdates.size} schoolName={selectedSchool.schoolName} onChangeSchool={() => requestView("SCHOOL_SELECT")} />}

      <main className="flex-1">
        <div className="mx-auto max-w-6xl px-4 pt-6 pb-28 sm:px-6 sm:pt-10 md:pb-16">
          <div className="space-y-6">
            {view === "SCHOOL_SELECT" || !selectedSchool ? <SchoolSelectionView schools={schools} loading={schoolLoading} error={schoolError} initialSchoolId={selectedSchool?.id || (() => { try { return localStorage.getItem("schoolfix_selected_school_v1") || ""; } catch { return ""; } })()} onRetry={() => void loadSchoolCatalog()} onSelect={selectSchool} /> : <>
            {view === "HOME" && (
              <UserHomeLandingView
                reports={allReportsMarked}
                onNavigateNewReport={() => setView("NEW_REPORT")}
                onNavigateReports={(tab) => { setReportsTab(tab ?? "ALL"); setView("REPORTS"); }}
                onOpenReportDetail={openReport}
              />
            )}

            <Suspense fallback={<ScreenLoading />}>
            {view === "NEW_REPORT" && (
              <StudentReportView
                school={selectedSchool}
                locations={schoolLocations}
                locationTypes={schoolLocationTypes}
                locationsLoading={schoolLocationsLoading}
                locationsError={schoolLocationsError}
                onSubmitReport={handleSubmitReport}
                isSubmitting={isSubmitting}
                onSuccessNavToMyReports={() => { setReportsTab("MINE"); setView("REPORTS"); }}
                onDirtyChange={setIsFormDirty}
                existingReports={allReportsMarked}
                onOpenReport={openReport}
                onReportsChanged={refreshAll}
                notices={notices}
              />
            )}

            {view === "REPORTS" && (
                <ReportListView
                schoolId={selectedSchool.id}
                allReports={allReportsMarked}
                myReports={myReports}
                isLoading={isLoading}
                onRefresh={refreshAll}
                isRefreshing={isRefreshing}
                onOpenReport={openReport}
                onNavigateNewReport={() => setView("NEW_REPORT")}
                initialTab={reportsTab}
                updates={myUpdates}
                onRecoverReport={handleRecoverReport}
                schoolName={selectedSchool.schoolName}
                notices={notices}
                onOpenBoard={openBoard}
              />
            )}
            {view === "STAFF" && (
              <StaffPortal schoolId={selectedSchool.id} schoolName={selectedSchool.schoolName} reports={allReportsMarked} onRefresh={refreshAll} initialReportId={pendingStaffReportId} initialTab={pendingStaffTab} onInitialReportOpened={clearPendingStaffReport} />
            )}
            </Suspense>
            </>}
          </div>
        </div>
      </main>

      <Suspense fallback={null}>
        {detailReport && (
          <ReportDetailModal
            report={detailReport}
            schoolId={selectedSchool?.id || ""}
            isOpen={Boolean(detailReport)}
            onClose={() => setDetailReport(null)}
            onReportUpdated={handleReportUpdated}
            onOpenReport={(id) => {
              const found = allReportsMarked.find((item) => item.id === id);
              if (found) openReport(found);
            }}
          />
        )}
      </Suspense>

      <UnsavedChangesModal
        isOpen={Boolean(pendingView)}
        title="작성 중인 내용 유실 주의"
        message="작성 내용은 현재 탭에 임시 저장되어 신고 화면으로 돌아오면 복구됩니다. 다만 첨부 사진과 AI 추가 질문 답변은 보관되지 않습니다. 이동하시겠습니까?"
        confirmText="이동하기"
        cancelText="계속 작성하기"
        onConfirm={() => {
          if (pendingView) {
            setIsFormDirty(false);
            setView(pendingView);
            setPendingView(null);
          }
        }}
        onCancel={() => setPendingView(null)}
      />

      <footer className="border-t border-slate-200 pb-24 pt-8 text-sm text-slate-500 md:pb-10 print:hidden">
        <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 sm:px-6 md:flex-row md:items-start md:justify-between">
          <div>
            <p className="font-display text-base text-slate-800">SchoolFix</p>
            <p className="mt-1 max-w-md break-keep leading-relaxed">학교 불편사항 신고와 시설 안전 관리. 이름·학번·연락처 없이 익명으로 신고할 수 있어요.</p>
          </div>
          <div className="flex flex-wrap gap-x-5 gap-y-2"><button type="button" onClick={() => setPolicySection("guide")} className="hover:text-slate-900">이용 방법</button><button type="button" onClick={() => setPolicySection("terms")} className="hover:text-slate-900">이용약관</button><button type="button" onClick={() => setPolicySection("privacy")} className="font-semibold text-slate-700 hover:text-slate-900">개인정보 안내</button><button type="button" onClick={() => setCreditsOpen(true)} className="hover:text-slate-900">제작한 사람들</button></div>
        </div>
      </footer>
      {policySection && <Suspense fallback={null}><ServicePolicyDialog section={policySection} onClose={() => setPolicySection(null)} /></Suspense>}
      {creditsOpen && <Suspense fallback={null}><CreditsDialog onClose={closeCredits} /></Suspense>}
    </div>
  );
}
