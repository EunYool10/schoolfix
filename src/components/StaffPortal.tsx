import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Activity, ArchiveRestore, BarChart3, Ban, Bell, BellOff, BellRing, ClipboardCheck, DatabaseBackup, Download, Gauge, Hammer, Inbox, KeyRound, LayoutDashboard, Loader2, LogOut, Map as MapIcon, Megaphone, MessageSquareText, RefreshCw, School as SchoolIcon, ScrollText, Search, ShieldCheck, UserCog } from "lucide-react";
import { RISK_LEVEL_MAP, STATUS_MAP, type SchoolReport, type StaffReport, type StaffSessionInfo } from "../types";
import { computeSla, slaLabel } from "../utils/sla";
import { preparePhoto } from "../utils/imageCompress";
import { disableStaffPush, enableStaffPush, previewDigest, setStaffDigest, staffPushStatus } from "../utils/push";
import { StaffInspectionsPanel } from "./StaffInspectionsPanel";
import { StaffStatsPanel } from "./StaffStatsPanel";
import { NotificationSettingsPanel } from "./NotificationSettingsPanel";
import { StaffReportDrawer, StaffReportListHeader, StaffReportRow, type Freshness, type ReplyTemplate } from "./StaffReportPanel";
import { ReplyTemplatesPanel } from "./ReplyTemplatesPanel";
import { StaffNoticesPanel } from "./StaffNoticesPanel";
import { MyPasswordForm, StaffAccountsPanel } from "./StaffAccountsPanel";
import { StaffBackupPanel } from "./StaffBackupPanel";
import { StaffDeletedReportsPanel } from "./StaffDeletedReportsPanel";
import { StaffAuditPanel } from "./StaffAuditPanel";
import { buildWorkOrderHtml } from "../utils/workOrder";
import { openPrintWindow } from "../utils/printWindow";
import type { InspectionItem } from "../utils/inspections";
import { PanelState } from "./PanelState";
import { useFacilityData, type FacilityData } from "./facility/facilityData";
import { DashboardPanel } from "./facility/DashboardPanel";
import { FacilityMapPanel } from "./facility/FacilityMapPanel";
import { WorkOrdersPanel, type WorkOrderDraft } from "./facility/WorkOrdersPanel";
import { FacilityInsightsPanel } from "./facility/FacilityInsightsPanel";
import { SafetyScorePanel } from "./facility/SafetyScorePanel";
import { ReportFacilityBox } from "./facility/ReportFacilityBox";

/** 운영진 화면 각 메뉴의 제목 */
function SectionTitle({ title }: { title: string }) {
  return <h1 className="text-[26px] leading-snug text-slate-900">{title}</h1>;
}

/** 운영진 화면이 신고 목록을 다시 받아오는 간격 */
const AUTO_REFRESH_MS = 30 * 1000;

interface StaffPortalProps {
  schoolId: string;
  schoolName: string;
  /** 공개 목록 — 운영진 목록을 받기 전까지 보여 주고, 처리 후 함께 새로고침한다. */
  reports: SchoolReport[];
  onRefresh: () => void;
  /** 담당 알림을 누르고 들어왔을 때 열 신고 */
  initialReportId?: string | null;
  /** 아침 요약을 누르고 들어왔을 때 열 탭 ("mine") */
  initialTab?: string | null;
  onInitialReportOpened?: () => void;
}

/** 담당자 칸 자동완성 목록 id */
const ASSIGNEE_LIST_ID = "staff-assignee-options";

interface SchoolApplication {
  id: string;
  schoolName: string;
  website: string;
  address: string;
  reason: string;
  requests: string;
  replyEmail: string;
  status: "new" | "reviewed";
  registeredSchoolId?: string | null;
  createdAt: string;
}

interface CustomSchool {
  id: string;
  schoolName: string;
  officialWebsite: string;
  address: string;
  highSchoolType?: string;
  supportStatus: string;
  verifiedAt: string;
}

interface BlockedDevice {
  id: string;
  until: string;
  reason: string;
  reportId: string | null;
  createdAt: string;
}

type Section = "dashboard" | "reports" | "workorders" | "map" | "insights" | "score" | "stats" | "inspections" | "notices" | "applications" | "blocked" | "notifications" | "templates" | "accounts" | "deleted" | "audit" | "backup";

/**
 * 신고 관리 위쪽 탭 — statusFilter 값과 같다. "open" 은 공개된 신고 중 아직 처리 완료가 아닌 것.
 * "mine" 은 개인 계정 이름이 담당자인 처리할 신고, "recurring" 은 다시 고장 난 곳으로 보이는 처리할 신고.
 */
const REPORT_TABS = [
  { filter: "open", label: "처리할 신고" },
  { filter: "mine", label: "내 담당" },
  { filter: "pending", label: "접수 대기" },
  { filter: "moderation-held", label: "공개 전 검토" },
  { filter: "overdue", label: "기한 초과" },
  { filter: "recurring", label: "다시 고장" },
  { filter: "completed", label: "처리 완료" },
  { filter: "all", label: "전체" },
] as const;

/** 처리할 신고 — 공개됐고 아직 처리 완료가 아닌 것 */
const isOpenReport = (report: StaffReport) => report.moderationStatus !== "held" && report.status !== "completed";

/** 공식 홈페이지 주소에서 학교 ID 후보를 만든다. (예: https://gahs-h.goegm.kr → gahs-h) */
function suggestSchoolId(website: string): string {
  try {
    const label = new URL(website).hostname.split(".")[0].toLowerCase();
    return /^[a-z0-9][a-z0-9-]{1,39}$/.test(label) && label !== "www" ? label : "";
  } catch {
    return "";
  }
}

export function StaffPortal({ schoolId, schoolName, reports, onRefresh, initialReportId, initialTab, onInitialReportOpened }: StaffPortalProps) {
  const [authenticated, setAuthenticated] = useState(false);
  const [role, setRole] = useState<"staff" | "teacher">("staff");
  const [loginRole, setLoginRole] = useState<"staff" | "teacher">("staff");
  const [checking, setChecking] = useState(true);
  const [sessionInfo, setSessionInfo] = useState<StaffSessionInfo | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPasswordForm, setShowPasswordForm] = useState(false);
  /** 자동 갱신으로 알게 된 새 신고·새 추가 설명. 운영진이 확인을 누르면 비운다. */
  const [fresh, setFresh] = useState<Map<string, Freshness>>(() => new Map());
  const [lastSyncedAt, setLastSyncedAt] = useState<Date | null>(null);
  /** 마지막으로 받은 목록 — 신고 id → 추가 설명 수 */
  const knownRef = useRef<Map<string, number> | null>(null);
  /** 오른쪽 상세 패널에 연 신고 */
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** 여러 건 처리용으로 고른 신고 */
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => new Set());
  const [bulkStatus, setBulkStatus] = useState("");
  const [bulkAssignee, setBulkAssignee] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [templates, setTemplates] = useState<ReplyTemplate[]>([]);
  /** 담당자 칸 자동완성 — 개인 계정 이름과 이 학교에서 써 온 담당자 */
  const [assigneeNames, setAssigneeNames] = useState<{ accounts: string[]; used: string[] }>({ accounts: [], used: [] });
  /** 이 브라우저의 담당 알림 — null 이면 쓸 수 없는 환경(알림 미설정·지원 안 함) */
  const [staffPush, setStaffPush] = useState<{ on: boolean; digest: boolean } | null>(null);
  const [noteBusy, setNoteBusy] = useState(false);
  /** 정기 점검에서 오늘 점검할 곳 수 (메뉴에 숫자로 보여 준다) */
  const [inspectionsDue, setInspectionsDue] = useState(0);
  /** 정기 점검 목록 — 시설 분석·관리 지표가 같이 쓴다 */
  const [inspections, setInspections] = useState<InspectionItem[]>([]);
  /** 신고 상세에서 수리 작업으로 넘어갈 때 — 새 작업 폼에 채울 값 / 열 작업 */
  const [workOrderPrefill, setWorkOrderPrefill] = useState<WorkOrderDraft | null>(null);
  const [workOrderOpenId, setWorkOrderOpenId] = useState<string | null>(null);
  const [staffPushBusy, setStaffPushBusy] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("open");
  const [riskFilter, setRiskFilter] = useState("all");
  const [sortMode, setSortMode] = useState<"risk" | "deadline" | "metoo">("risk");
  const [staffReports, setStaffReports] = useState<StaffReport[] | null>(null);
  const [schoolApplications, setSchoolApplications] = useState<SchoolApplication[]>([]);
  const [customSchools, setCustomSchools] = useState<CustomSchool[]>([]);
  const [blockedDevices, setBlockedDevices] = useState<BlockedDevice[]>([]);
  const [registeringId, setRegisteringId] = useState<string | null>(null);
  const [activeSection, setActiveSection] = useState<Section>("dashboard");
  /** 학교 지도 · 수리 작업 — 로그인하면 한 번 받아 현황·지도·수리 작업·신고 상세가 같이 쓴다 */
  const facility = useFacilityData(schoolId, authenticated);

  // 운영진 목록을 받기 전에는 공개 목록으로 먼저 보여 준다(이력·기기 정보만 비어 있다).
  const displayedReports: StaffReport[] = useMemo(
    () => staffReports ?? reports.map(({ followups: _mine, ...report }) => ({ ...report, history: [], reporter: { deviceReportCount: 0, blocked: false } })),
    [staffReports, reports]
  );

  /** 개인 계정 이름. 담당자 칸에 이 이름이 적힌 신고가 "내 담당" 이다. */
  const myName = sessionInfo?.hasAccount ? sessionInfo.name?.trim() || null : null;
  const isMine = useCallback((report: StaffReport) => Boolean(myName) && report.assignee?.trim() === myName, [myName]);

  const summary = useMemo(() => {
    const open = displayedReports.filter(isOpenReport);
    const counts: Record<string, number> = {
      all: displayedReports.length,
      open: open.length,
      mine: open.filter(isMine).length,
      pending: open.filter((report) => report.status === "pending").length,
      "moderation-held": displayedReports.filter((report) => report.moderationStatus === "held").length,
      overdue: open.filter((report) => computeSla(report).overdue).length,
      recurring: open.filter((report) => report.recurrence).length,
      completed: displayedReports.filter((report) => report.moderationStatus !== "held" && report.status === "completed").length,
    };
    return counts;
  }, [displayedReports, isMine]);

  // "내 담당" 은 개인 계정일 때만, "다시 고장" 은 해당 신고가 있을 때만(또는 그 탭을 보고 있을 때) 보여 준다.
  // "공개 전 검토" 는 운영진만 한다 — 교사에게는 공개 보류 신고가 오지 않아 늘 0건이다.
  const reportTabs = REPORT_TABS.filter((tab) => (tab.filter !== "mine" || myName) && (tab.filter !== "moderation-held" || role === "staff") && (tab.filter !== "recurring" || summary.recurring > 0 || statusFilter === "recurring"));

  const visibleReports = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    const riskOrder = { 긴급: 0, 높음: 1, 중간: 2, 낮음: 3 } as const;
    return displayedReports
      .filter((report) => {
        if (statusFilter === "all") return true;
        if (statusFilter === "open") return isOpenReport(report);
        if (statusFilter === "mine") return isOpenReport(report) && isMine(report);
        if (statusFilter === "recurring") return isOpenReport(report) && Boolean(report.recurrence);
        if (statusFilter === "moderation-held") return report.moderationStatus === "held";
        if (statusFilter === "overdue") return report.moderationStatus !== "held" && computeSla(report).overdue;
        return report.moderationStatus !== "held" && report.status === statusFilter;
      })
      .filter((report) => riskFilter === "all" || report.riskLevel === riskFilter)
      .filter((report) => !query || [report.id, report.title, report.description, report.location, report.locationDetail, report.category, report.assignee]
        .some((value) => value?.toLocaleLowerCase().includes(query)))
      .sort((a, b) => {
        if (sortMode === "deadline") {
          // 완료 건은 뒤로, 나머지는 기한이 가까운(또는 이미 지난) 순서
          const doneA = a.status === "completed" ? 1 : 0;
          const doneB = b.status === "completed" ? 1 : 0;
          return doneA - doneB || computeSla(a).dueAt.localeCompare(computeSla(b).dueAt);
        }
        if (sortMode === "metoo") return (b.meTooCount ?? 0) - (a.meTooCount ?? 0) || b.createdAt.localeCompare(a.createdAt);
        const riskA = a.riskLevel ? riskOrder[a.riskLevel] : 4;
        const riskB = b.riskLevel ? riskOrder[b.riskLevel] : 4;
        return riskA - riskB || new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      });
  }, [displayedReports, search, statusFilter, riskFilter, sortMode, isMine]);

  /** 줄을 누르면 상세 패널을 연다. 연 신고의 "새 신고" 표시는 지운다. */
  const openReport = useCallback((id: string) => {
    setSelectedId(id);
    setError("");
    setNotice("");
    setFresh((current) => {
      if (!current.has(id)) return current;
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  }, []);
  const closeReport = useCallback(() => setSelectedId(null), []);
  // 상태를 바꿔 지금 탭에서 빠진 신고도 패널은 계속 보여 준다(목록 위치만 없어진다).
  const selectedReport = selectedId ? displayedReports.find((report) => report.id === selectedId) ?? null : null;
  const selectedIndex = selectedReport ? visibleReports.findIndex((report) => report.id === selectedReport.id) : -1;

  const exportCsv = () => {
    const columns = ["접수번호", "접수일시", "학교", "위치 유형", "세부 위치", "분류", "위험도", "상태", "처리 기한", "조치 예정일", "나도 겪었어요", "제목", "신고 내용", "담당자", "처리 메모", "학생 답변", "만족도", "다시 고장 (지난 신고)"];
    const escapeCell = (value: unknown) => {
      const cell = String(value ?? "");
      // 신고 내용은 사용자가 작성하므로 스프레드시트 수식 실행을 막는다.
      const safeCell = /^[\s\u0000-\u001f]*[=+\-@]/.test(cell) ? `'${cell}` : cell;
      return `"${safeCell.replace(/"/g, '""')}"`;
    };
    const rows = visibleReports.map((report) => [
      report.id, new Date(report.createdAt).toLocaleString("ko-KR"), report.schoolName, report.locationType || report.location,
      [report.locationDetail, report.buildingName, report.floor, report.department, report.grade ? `${report.grade}학년` : null, report.className, report.roomName].filter(Boolean).join(" · "),
      report.category, report.riskLevel, STATUS_MAP[report.status]?.label ?? report.status,
      slaLabel(computeSla(report)), report.plannedDate ?? "", report.meTooCount ?? 0,
      report.title, report.description, report.assignee, report.resolutionNote, report.reporterReply,
      report.feedback ? (report.feedback.resolved ? "해결됨" : "미해결") : "",
      report.recurrence?.id ?? "",
    ]);
    const csv = "﻿" + [columns, ...rows].map((row) => row.map(escapeCell).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `schoolfix-reports-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  /** 서버가 알려 준 세션으로 화면 상태를 맞춘다. 다른 학교의 교사 세션이면 로그인 전 상태로 둔다. */
  const applySession = useCallback((json: StaffSessionInfo) => {
    const sessionRole = json.role === "teacher" ? "teacher" : "staff";
    setRole(sessionRole);
    setLoginRole(sessionRole);
    setSessionInfo(json);
    const ok = Boolean(json.authenticated) && (sessionRole === "staff" || json.schoolId === schoolId);
    setAuthenticated(ok);
    return ok;
  }, [schoolId]);

  useEffect(() => {
    fetch("/api/staff/session").then((res) => res.json()).then((json) => { applySession(json); })
      .catch(() => setError("로그인 상태를 확인하지 못했습니다.")).finally(() => setChecking(false));
  }, [applySession]);

  const refreshStaffReports = useCallback(async () => {
    try {
      const res = await fetch(`/api/staff/reports?schoolId=${encodeURIComponent(schoolId)}`);
      const json = await res.json();
      if (res.status === 401) {
        // 다른 곳에서 로그아웃됐거나 관리자가 계정을 껐다.
        setAuthenticated(false);
        setError("로그인이 끝났습니다. 다시 로그인해주세요.");
        return;
      }
      if (!res.ok || !json.ok) return;
      const list: StaffReport[] = Array.isArray(json.data) ? json.data : [];
      const known = knownRef.current;
      if (known) {
        const changes: Array<[string, Freshness]> = [];
        for (const report of list) {
          const before = known.get(report.id);
          if (before === undefined) changes.push([report.id, "new"]);
          else if ((report.followups?.length ?? 0) > before) changes.push([report.id, "followup"]);
        }
        if (changes.length) setFresh((current) => {
          const next = new Map(current);
          // 새 신고 표시는 추가 설명 표시보다 우선한다.
          for (const [id, kind] of changes) if (next.get(id) !== "new") next.set(id, kind);
          return next;
        });
      }
      // 한 번 본 신고는 목록에서 빠져도(삭제) 기억해 둔다. 되살린 신고를 "새로 들어옴" 으로 착각하지 않게.
      knownRef.current = new Map([...(known ?? []), ...list.map((report): [string, number] => [report.id, report.followups?.length ?? 0])]);
      setStaffReports(list);
      setLastSyncedAt(new Date());
    } catch { /* keep existing list */ }
  }, [schoolId]);

  useEffect(() => {
    setStaffReports(null);
    knownRef.current = null;
    setFresh(new Map());
    if (authenticated) void refreshStaffReports();
  }, [authenticated, role, refreshStaffReports]);

  /*
   * 자동 갱신 — 새 신고가 들어와도 새로고침 없이 보이게 한다.
   * 화면이 보일 때만 받아오고, 처리 내용을 입력하는 중(입력칸에 커서가 있을 때)에는 건너뛴다.
   * 다른 탭에 갔다가 돌아오면 바로 한 번 받아온다.
   */
  useEffect(() => {
    if (!authenticated) return;
    const tick = () => {
      if (document.visibilityState !== "visible") return;
      const active = document.activeElement as HTMLElement | null;
      if (active && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) && active.closest("form")) return;
      void refreshStaffReports();
    };
    const timer = window.setInterval(tick, AUTO_REFRESH_MS);
    const onVisible = () => { if (document.visibilityState === "visible") tick(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [authenticated, refreshStaffReports]);

  // 새 소식이 있으면 브라우저 탭 제목에도 표시한다(다른 탭을 보고 있어도 알 수 있게).
  useEffect(() => {
    const original = document.title.replace(/^\(\d+\) /, "");
    document.title = fresh.size > 0 ? `(${fresh.size}) ${original}` : original;
    return () => { document.title = original; };
  }, [fresh]);
  const freshNew = [...fresh.values()].filter((kind) => kind === "new").length;
  const freshFollowups = fresh.size - freshNew;

  const refreshApplications = async () => {
    try {
      const [applicationsRes, schoolsRes] = await Promise.all([fetch("/api/staff/school-applications"), fetch("/api/staff/schools")]);
      const [applicationsJson, schoolsJson] = await Promise.all([applicationsRes.json(), schoolsRes.json()]);
      if (applicationsRes.ok && applicationsJson.ok) setSchoolApplications(Array.isArray(applicationsJson.data) ? applicationsJson.data : []);
      if (schoolsRes.ok && schoolsJson.ok) setCustomSchools(Array.isArray(schoolsJson.data) ? schoolsJson.data : []);
    } catch { /* keep the last loaded inbox */ }
  };

  const refreshBlocked = async () => {
    try {
      const res = await fetch("/api/staff/blocked-reporters");
      const json = await res.json();
      if (res.ok && json.ok) setBlockedDevices(Array.isArray(json.data) ? json.data : []);
    } catch { /* keep the last list */ }
  };

  useEffect(() => {
    if (authenticated && role === "staff") {
      void refreshApplications();
      void refreshBlocked();
    }
  }, [authenticated, role]);

  // 자주 쓰는 문구 — 운영진·교사 모두 처리 패널에서 쓴다.
  useEffect(() => {
    if (!authenticated) return;
    fetch("/api/staff/reply-templates").then((res) => res.json()).then((json) => {
      if (json.ok && Array.isArray(json.data)) setTemplates(json.data);
    }).catch(() => undefined);
  }, [authenticated, role]);

  // 정기 점검 — 메뉴의 오늘 점검할 곳 수와 시설 분석·관리 지표에 쓰려고 로그인할 때 한 번 받아 둔다.
  const refreshInspections = useCallback(() => {
    fetch(`/api/staff/inspections?schoolId=${encodeURIComponent(schoolId)}`).then((res) => res.json()).then((json) => {
      if (!json.ok || !Array.isArray(json.data)) return;
      setInspections(json.data);
      setInspectionsDue(json.data.filter((item: { state?: string }) => item.state === "due").length);
    }).catch(() => undefined);
  }, [schoolId]);
  useEffect(() => { if (authenticated) refreshInspections(); }, [authenticated, role, refreshInspections]);

  // 담당자 칸 자동완성 — 신고 목록을 다시 받을 때 함께 새로 받는다(새로 적은 담당자도 목록에 오르게).
  const refreshAssigneeNames = useCallback(() => {
    fetch(`/api/staff/assignee-names?schoolId=${encodeURIComponent(schoolId)}`).then((res) => res.json()).then((json) => {
      if (json.ok) setAssigneeNames({ accounts: Array.isArray(json.accounts) ? json.accounts : [], used: Array.isArray(json.used) ? json.used : [] });
    }).catch(() => undefined);
  }, [schoolId]);
  useEffect(() => { if (authenticated) refreshAssigneeNames(); }, [authenticated, role, refreshAssigneeNames]);

  // 담당 알림 — 개인 계정일 때만 켤 수 있다.
  useEffect(() => {
    if (!authenticated || !sessionInfo?.hasAccount) { setStaffPush(null); return; }
    let cancelled = false;
    void staffPushStatus().then((value) => { if (!cancelled) setStaffPush(value); });
    return () => { cancelled = true; };
  }, [authenticated, sessionInfo?.hasAccount, sessionInfo?.name]);

  const toggleStaffPush = async () => {
    setStaffPushBusy(true); setError(""); setNotice("");
    try {
      if (staffPush?.on) {
        await disableStaffPush();
        setStaffPush({ on: false, digest: false });
        setNotice("이 기기의 담당 알림과 아침 요약을 껐습니다.");
      } else {
        await enableStaffPush();
        setStaffPush({ on: true, digest: true });
        setNotice(`이 기기에서 담당 알림을 받습니다. 담당자 칸에 '${myName}'(으)로 지정되면 알림이 오고, 매일 아침 8시쯤 오늘 할 일 요약도 옵니다.`);
      }
    } catch (err) { setError(err instanceof Error ? err.message : "알림을 설정하지 못했습니다."); }
    finally { setStaffPushBusy(false); }
  };

  const toggleDigest = async (on: boolean) => {
    setStaffPushBusy(true); setError(""); setNotice("");
    try {
      await setStaffDigest(on);
      setStaffPush({ on: true, digest: on });
      setNotice(on ? "매일 아침 8시쯤 오늘 할 일 요약을 받습니다." : "아침 요약을 껐습니다. 담당 알림은 그대로 받습니다.");
    } catch (err) { setError(err instanceof Error ? err.message : "아침 요약 설정을 바꾸지 못했습니다."); }
    finally { setStaffPushBusy(false); }
  };

  const tryDigest = async () => {
    setStaffPushBusy(true); setError(""); setNotice("");
    try {
      const { text, sent } = await previewDigest();
      setNotice(text ? `지금 요약: ${text}${sent ? ` — 이 계정의 기기 ${sent}곳으로 보냈습니다.` : ""}` : "지금은 요약할 일이 없습니다. (내 담당·담당자 없는 신고·점검할 곳이 모두 0)");
    } catch (err) { setError(err instanceof Error ? err.message : "요약을 만들지 못했습니다."); }
    finally { setStaffPushBusy(false); }
  };

  // 담당 알림을 누르고 들어왔으면 목록을 받은 뒤 그 신고를 연다.
  useEffect(() => {
    if (!initialReportId || !staffReports) return;
    if (staffReports.some((report) => report.id === initialReportId)) {
      setActiveSection("reports");
      openReport(initialReportId);
    } else {
      setNotice(`${initialReportId} 신고를 찾지 못했습니다. 지워졌거나 다른 학교의 신고일 수 있습니다.`);
    }
    onInitialReportOpened?.();
  }, [initialReportId, staffReports, openReport, onInitialReportOpened]);

  // 아침 요약을 누르고 들어왔으면 "내 담당" 탭을 연다.
  useEffect(() => {
    if (!initialTab || !staffReports) return;
    setActiveSection("reports");
    if (initialTab === "mine" && myName) setStatusFilter("mine");
    onInitialReportOpened?.();
  }, [initialTab, staffReports, myName, onInitialReportOpened]);

  const afterChange = async () => {
    await refreshStaffReports();
    refreshAssigneeNames();
    onRefresh();
  };

  /** 현황·지도·수리 작업에서 신고를 연다 — 신고 상세는 어느 메뉴에서든 위에 열린다. */
  const showReports = (filter: string, risk = "all") => {
    setActiveSection("reports");
    setStatusFilter(filter);
    setRiskFilter(risk);
    setSearch("");
    setError(""); setNotice("");
  };
  const goSection = (section: Section) => { setActiveSection(section); setError(""); setNotice(""); };
  const openWorkOrderDraft = (draft: WorkOrderDraft) => { setSelectedId(null); setWorkOrderPrefill(draft); goSection("workorders"); };
  const openWorkOrder = (id: string) => { setSelectedId(null); setWorkOrderOpenId(id); goSection("workorders"); };
  const clearWorkOrderPrefill = useCallback(() => setWorkOrderPrefill(null), []);
  const clearWorkOrderOpenId = useCallback(() => setWorkOrderOpenId(null), []);
  /** 학교 지도·수리 작업이 필요한 화면 — 불러오는 중·오류·권한 없음을 같은 모양으로 */
  const withFacility = (render: (data: FacilityData) => ReactNode) => {
    if (facility.state.status === "error") return <PanelState kind={facility.state.denied ? "denied" : "error"} title={facility.state.message} onRetry={facility.state.denied ? undefined : () => void facility.reload()}>{facility.state.denied ? "다시 로그인하거나, 이 학교를 맡은 계정인지 확인해주세요." : null}</PanelState>;
    if (!facility.data) return <PanelState kind="loading" title="학교 지도와 수리 작업을 불러오는 중입니다" />;
    return render(facility.data);
  };

  /** 고친 뒤 사진 올리기 — 브라우저에서 줄인 뒤 올린다. */
  const uploadResolutionPhotos = async (report: StaffReport, files: File[]) => {
    setPhotoBusy(true); setError(""); setNotice("");
    try {
      const photos = await Promise.all(files.map((file) => preparePhoto(file)));
      const res = await fetch(`/api/staff/reports/${encodeURIComponent(report.id)}/resolution-photos?schoolId=${encodeURIComponent(schoolId)}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ photos: photos.map((photo) => ({ dataUrl: photo.dataUrl, name: photo.name })) }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "사진을 올리지 못했습니다.");
      setNotice(`고친 뒤 사진 ${photos.length}장을 올렸습니다. 학생 화면에 바로 보입니다.`);
      await afterChange();
    } catch (err) { setError(err instanceof Error ? err.message : "사진을 올리지 못했습니다."); }
    finally { setPhotoBusy(false); }
  };

  /** 공개된 신고를 학교만 보기로 돌린다 (반대로는 못 돌린다). */
  const makePrivate = async (report: StaffReport) => {
    if (!window.confirm(`${report.id} 신고를 학교만 보기로 바꿀까요?\n공개 목록·통계·AI 요약에서 빠지고, 신고한 학생과 운영진·교사만 봅니다. 다시 공개로 돌릴 수는 없습니다.`)) return;
    setBusyId(report.id); setError(""); setNotice("");
    try {
      const res = await fetch(`/api/staff/reports/${encodeURIComponent(report.id)}/make-private?schoolId=${encodeURIComponent(schoolId)}`, { method: "POST" });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "공개 범위를 바꾸지 못했습니다.");
      setNotice(`${report.id} 신고를 학교만 보기로 바꿨습니다.`);
      await afterChange();
    } catch (err) { setError(err instanceof Error ? err.message : "공개 범위를 바꾸지 못했습니다."); }
    finally { setBusyId(null); }
  };

  /** 내부 메모 — 학생에게는 보이지 않는다. 목록을 다시 받지 않고 돌아온 신고만 바꿔 끼운다. */
  const replaceStaffReport = (updated: StaffReport) => setStaffReports((current) => current ? current.map((item) => (item.id === updated.id ? updated : item)) : current);
  const addNote = async (report: StaffReport, text: string): Promise<boolean> => {
    setNoteBusy(true); setError(""); setNotice("");
    try {
      const res = await fetch(`/api/staff/reports/${encodeURIComponent(report.id)}/notes?schoolId=${encodeURIComponent(schoolId)}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "메모를 저장하지 못했습니다.");
      replaceStaffReport(json.data);
      return true;
    } catch (err) { setError(err instanceof Error ? err.message : "메모를 저장하지 못했습니다."); return false; }
    finally { setNoteBusy(false); }
  };
  const deleteNote = async (report: StaffReport, noteId: string) => {
    if (!window.confirm("이 메모를 지울까요?")) return;
    setNoteBusy(true); setError(""); setNotice("");
    try {
      const res = await fetch(`/api/staff/reports/${encodeURIComponent(report.id)}/notes/${encodeURIComponent(noteId)}?schoolId=${encodeURIComponent(schoolId)}`, { method: "DELETE" });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "메모를 지우지 못했습니다.");
      replaceStaffReport(json.data);
    } catch (err) { setError(err instanceof Error ? err.message : "메모를 지우지 못했습니다."); }
    finally { setNoteBusy(false); }
  };

  const deleteResolutionPhoto = async (report: StaffReport, url: string) => {
    if (!window.confirm("이 사진을 지울까요? 학생 화면에서도 사라지고 되살릴 수 없습니다.")) return;
    setPhotoBusy(true); setError(""); setNotice("");
    try {
      const photoId = url.replace(/^\/api\/photos\//, "");
      const res = await fetch(`/api/staff/reports/${encodeURIComponent(report.id)}/resolution-photos/${photoId}?schoolId=${encodeURIComponent(schoolId)}`, { method: "DELETE" });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "사진을 지우지 못했습니다.");
      setNotice("고친 뒤 사진을 지웠습니다.");
      await afterChange();
    } catch (err) { setError(err instanceof Error ? err.message : "사진을 지우지 못했습니다."); }
    finally { setPhotoBusy(false); }
  };

  /** 고른 신고 중 지금 목록에 보이고 처리할 수 있는 것만 바꾼다. 다른 탭에 숨은 신고가 같이 바뀌지 않게. */
  const checkedVisible = visibleReports.filter((report) => checkedIds.has(report.id) && report.moderationStatus !== "held");
  const checkableVisible = visibleReports.filter((report) => report.moderationStatus !== "held");
  const setChecked = (id: string, checked: boolean) => setCheckedIds((current) => {
    const next = new Set(current);
    if (checked) next.add(id); else next.delete(id);
    return next;
  });

  const applyBulk = async () => {
    const ids = checkedVisible.map((report) => report.id);
    const assignee = bulkAssignee.trim();
    if (ids.length === 0 || (!bulkStatus && !assignee)) return;
    setBulkBusy(true); setError(""); setNotice("");
    try {
      const res = await fetch(`/api/staff/reports/bulk?schoolId=${encodeURIComponent(schoolId)}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids, ...(bulkStatus ? { status: bulkStatus } : {}), ...(assignee ? { assignee } : {}) }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "여러 신고를 저장하지 못했습니다.");
      const skipped = Array.isArray(json.skipped) ? json.skipped.length : 0;
      setNotice(`${json.updated}건을 한 번에 바꿨습니다.${skipped ? ` ${skipped}건은 공개 전 검토 중이거나 지워져서 건너뛰었습니다.` : ""}`);
      setCheckedIds(new Set());
      setBulkStatus("");
      setBulkAssignee("");
      await afterChange();
    } catch (err) { setError(err instanceof Error ? err.message : "여러 신고를 저장하지 못했습니다."); }
    finally { setBulkBusy(false); }
  };

  /** 중복 신고를 원래 신고에 합친다. 합친 뒤에는 원래 신고를 패널에 연다. */
  const mergeReport = async (report: StaffReport, targetId: string) => {
    setBusyId(report.id); setError(""); setNotice("");
    try {
      const res = await fetch(`/api/staff/reports/${encodeURIComponent(report.id)}/merge?schoolId=${encodeURIComponent(schoolId)}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ targetId }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "신고를 합치지 못했습니다.");
      await afterChange();
      setSelectedId(targetId);
      setNotice(`${report.id} 신고를 ${targetId}에 합쳤습니다. 관리자는 '삭제된 신고'에서 되살릴 수 있습니다.`);
    } catch (err) { setError(err instanceof Error ? err.message : "신고를 합치지 못했습니다."); }
    finally { setBusyId(null); }
  };

  const updateApplicationStatus = async (application: SchoolApplication) => {
    const action = application.status === "new" ? "mark-reviewed" : "mark-new";
    setError(""); setNotice("");
    try {
      const response = await fetch(`/api/staff/school-applications/${encodeURIComponent(application.id)}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }),
      });
      const json = await response.json();
      if (!response.ok || !json.ok) throw new Error(json.error || "신청 상태를 변경하지 못했습니다.");
      setSchoolApplications((current) => current.map((item) => item.id === application.id ? { ...item, status: action === "mark-reviewed" ? "reviewed" : "new" } : item));
    } catch (err) { setError(err instanceof Error ? err.message : "신청 상태를 변경하지 못했습니다."); }
  };

  const deleteApplication = async (application: SchoolApplication) => {
    if (!window.confirm(`${application.schoolName} 신청을 메일함에서 영구 삭제할까요?`)) return;
    setError("");
    try {
      const response = await fetch(`/api/staff/school-applications/${encodeURIComponent(application.id)}`, { method: "DELETE" });
      const json = await response.json();
      if (!response.ok || !json.ok) throw new Error(json.error || "신청을 삭제하지 못했습니다.");
      setSchoolApplications((current) => current.filter((item) => item.id !== application.id));
    } catch (err) { setError(err instanceof Error ? err.message : "신청을 삭제하지 못했습니다."); }
  };

  const registerSchool = async (event: FormEvent<HTMLFormElement>, application: SchoolApplication) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError(""); setNotice("");
    setBusyId(application.id);
    try {
      const response = await fetch("/api/staff/schools", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          applicationId: application.id,
          id: form.get("id"),
          schoolName: form.get("schoolName"),
          officialWebsite: form.get("officialWebsite"),
          address: form.get("address"),
          highSchoolType: form.get("highSchoolType") || undefined,
        }),
      });
      const json = await response.json();
      if (!response.ok || !json.ok) throw new Error(json.error || "학교를 등록하지 못했습니다.");
      setNotice(`${json.data.schoolName}을(를) 지원 학교로 등록했습니다. 학교 선택 화면에 바로 나타납니다.`);
      setRegisteringId(null);
      await refreshApplications();
    } catch (err) { setError(err instanceof Error ? err.message : "학교를 등록하지 못했습니다."); }
    finally { setBusyId(null); }
  };

  const stopSchool = async (school: CustomSchool) => {
    if (!window.confirm(`${school.schoolName} 지원을 중지할까요? 기존 신고는 남지만 학교 선택 화면에서 사라집니다.`)) return;
    setError("");
    try {
      const response = await fetch(`/api/staff/schools/${encodeURIComponent(school.id)}`, { method: "DELETE" });
      const json = await response.json();
      if (!response.ok || !json.ok) throw new Error(json.error || "지원을 중지하지 못했습니다.");
      await refreshApplications();
    } catch (err) { setError(err instanceof Error ? err.message : "지원을 중지하지 못했습니다."); }
  };

  const unblockDevice = async (device: BlockedDevice) => {
    setError("");
    try {
      const response = await fetch(`/api/staff/blocked-reporters/${encodeURIComponent(device.id)}`, { method: "DELETE" });
      const json = await response.json();
      if (!response.ok || !json.ok) throw new Error(json.error || "보류를 해제하지 못했습니다.");
      setBlockedDevices((current) => current.filter((item) => item.id !== device.id));
    } catch (err) { setError(err instanceof Error ? err.message : "보류를 해제하지 못했습니다."); }
  };

  const moderate = async (report: StaffReport, action: "approve" | "reject") => {
    setBusyId(report.id); setError(""); setNotice("");
    try {
      const res = await fetch(`/api/staff/reports/${encodeURIComponent(report.id)}/moderation?schoolId=${encodeURIComponent(schoolId)}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "검토 결과를 저장하지 못했습니다.");
      setNotice(`${report.id} 신고를 ${action === "approve" ? "승인" : "삭제"}했습니다.`);
      await afterChange();
    } catch (err) { setError(err instanceof Error ? err.message : "검토 결과를 저장하지 못했습니다."); }
    finally { setBusyId(null); }
  };

  /** 신고 삭제 — 사유를 적어야 하고, 누가 지웠는지 처리 이력과 운영 기록에 남는다. 관리자가 되살릴 수 있다. */
  const deleteReport = async (event: FormEvent<HTMLFormElement>, report: StaffReport) => {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get("reason") || "").trim();
    setBusyId(report.id); setError(""); setNotice("");
    try {
      const res = await fetch(`/api/staff/reports/${encodeURIComponent(report.id)}?schoolId=${encodeURIComponent(schoolId)}`, {
        method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reason }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "신고를 삭제하지 못했습니다.");
      setNotice(`${report.id} 신고를 삭제했습니다. 관리자는 '삭제된 신고'에서 되살릴 수 있습니다.`);
      await afterChange();
    } catch (err) { setError(err instanceof Error ? err.message : "신고를 삭제하지 못했습니다."); }
    finally { setBusyId(null); }
  };

  /** 신고 한 건을 시설 담당자·업체에 넘길 작업 요청서로 인쇄하거나 PDF 로 저장한다. */
  const printWorkOrder = (report: StaffReport) => {
    const html = buildWorkOrderHtml({ report, schoolName: report.schoolName || schoolName, origin: window.location.origin });
    if (openPrintWindow(html)) setError("");
    else setError("팝업이 차단되어 작업 요청서를 열 수 없습니다. 브라우저의 팝업 차단을 해제한 뒤 다시 시도해주세요.");
  };

  const markSpam = async (report: StaffReport) => {
    if (!window.confirm(`${report.id} 신고를 장난 신고로 처리할까요?\n신고가 삭제되고, 같은 기기에서 오는 신고는 30일 동안 공개 전에 운영진 검토를 거칩니다. 관리자는 '삭제된 신고'에서 되살릴 수 있습니다.`)) return;
    setBusyId(report.id); setError(""); setNotice("");
    try {
      const res = await fetch(`/api/staff/reports/${encodeURIComponent(report.id)}/spam?schoolId=${encodeURIComponent(schoolId)}`, { method: "POST" });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "장난 신고 처리를 하지 못했습니다.");
      setNotice(json.warning || (json.blocked ? `${report.id} 신고를 삭제하고 접수 기기를 검토 대상으로 지정했습니다.` : `${report.id} 신고를 삭제했습니다. (기기 정보가 없는 이전 신고)`));
      await afterChange();
      void refreshBlocked();
    } catch (err) { setError(err instanceof Error ? err.message : "장난 신고 처리를 하지 못했습니다."); }
    finally { setBusyId(null); }
  };

  const login = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    setNotice("");
    try {
      await fetch("/api/staff/logout", { method: "POST" });
      const res = await fetch(loginRole === "teacher" ? "/api/staff/teacher-login" : "/api/staff/login", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(loginRole === "teacher" ? { username, password, schoolId } : { username, password }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "로그인하지 못했습니다.");
      setPassword("");
      // 서버가 정한 역할을 따른다. 운영진 탭에서 교사 계정으로 들어오면 교사 화면이 된다.
      if (!applySession(json)) {
        await fetch("/api/staff/logout", { method: "POST" });
        throw new Error("이 계정은 다른 학교의 교사 계정입니다. 소속 학교를 선택한 뒤 로그인해주세요.");
      }
      if (json.role === "teacher") {
        setSchoolApplications([]);
        setBlockedDevices([]);
        setActiveSection("dashboard");
        // 앞서 운영진이 "공개 전 검토" 를 보다 나갔으면, 교사 화면에 없는 탭이 골라진 채로 남지 않게 한다.
        setStatusFilter((current) => (current === "moderation-held" ? "open" : current));
      } else if (!json.isAdmin && (activeSection === "accounts" || activeSection === "backup" || activeSection === "deleted" || activeSection === "audit")) {
        setActiveSection("dashboard");
      }
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "로그인하지 못했습니다.");
    }
  };

  const logout = async () => {
    await fetch("/api/staff/logout", { method: "POST" });
    setAuthenticated(false);
    setSessionInfo(null);
    setShowPasswordForm(false);
    setLoginRole(role);
  };

  const isAdmin = Boolean(sessionInfo?.isAdmin);
  // 신고를 지우는 일은 누가 했는지 남도록 개인 계정으로만 한다(서버도 같은 규칙으로 막는다).
  const canDelete = Boolean(sessionInfo?.hasAccount);
  const deleteHint = "삭제는 개인 계정으로 로그인해야 할 수 있습니다";

  const saveReport = async (event: FormEvent<HTMLFormElement>, report: StaffReport) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusyId(report.id);
    setError("");
    setNotice("");
    try {
      const res = await fetch(`/api/staff/reports/${encodeURIComponent(report.id)}?schoolId=${encodeURIComponent(schoolId)}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          status: form.get("status"),
          assignee: form.get("assignee"),
          plannedDate: form.get("plannedDate") ?? undefined,
          resolutionNote: form.get("resolutionNote"),
          reporterReply: form.get("reporterReply"),
          // 화면을 열었을 때의 값. 서버가 내가 고친 칸만 저장하고, 그사이 다른 사람이 바꾼 칸은 지키게 한다.
          base: { status: report.status, assignee: report.assignee, plannedDate: report.plannedDate, resolutionNote: report.resolutionNote, reporterReply: report.reporterReply },
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "변경 내용을 저장하지 못했습니다.");
      setNotice(`${report.id} 처리 내용을 저장했습니다.`);
      await afterChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : "변경 내용을 저장하지 못했습니다.");
    } finally {
      setBusyId(null);
    }
  };

  if (checking) return <div className="py-20 text-center text-slate-500"><Loader2 className="inline h-5 w-5 animate-spin" /> 확인 중</div>;

  if (!authenticated) return (
    <section className="mx-auto max-w-md rounded-3xl border border-slate-200 bg-white p-6 sm:p-9">
      <p className="font-hand text-[22px] leading-none text-blue-600">선생님·운영진 전용</p>
      <div className="mb-5 mt-5 flex gap-6 border-b border-slate-200">{([["staff", "운영진"], ["teacher", "교사"]] as const).map(([value, label]) => <button key={value} type="button" onClick={() => { setLoginRole(value); setError(""); }} aria-pressed={loginRole === value} className={`-mb-px border-b-[3px] pb-2.5 text-[15px] font-bold ${loginRole === value ? "border-blue-600 text-slate-900" : "border-transparent text-slate-500 hover:text-slate-800"}`}>{label}</button>)}</div>
      <h1 className="text-2xl text-slate-900">{loginRole === "teacher" ? "교사 로그인" : "운영진 로그인"}</h1>
      <p className="mt-2 text-sm leading-relaxed text-slate-600">{loginRole === "teacher" ? <><strong>{schoolName}</strong> 교사 개인 계정 또는 학교 공용 비밀번호로 로그인합니다. 소속 학교 신고만 관리할 수 있습니다.</> : "개인 계정 또는 공용 운영진 비밀번호로 로그인하면 신고 처리 상태와 담당자 정보를 관리할 수 있습니다."}</p>
      <form className="mt-6 space-y-4" onSubmit={login}>
        <div>
          <label className="block text-sm font-semibold text-slate-700" htmlFor="staff-username">아이디</label>
          <input id="staff-username" autoComplete="username" autoCapitalize="none" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} placeholder={loginRole === "teacher" ? "학교 공용 비밀번호면 비워 두세요" : "공용 운영진 비밀번호면 비워 두세요"} className="mt-2 w-full px-3.5 py-3" />
        </div>
        <label className="block text-sm font-semibold text-slate-700" htmlFor="staff-password">비밀번호</label>
        <input id="staff-password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} className="w-full px-3.5 py-3" />
        {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
        <button className="w-full rounded-2xl bg-blue-600 px-4 py-3.5 font-bold text-white hover:bg-blue-700">로그인</button>
      </form>
    </section>
  );

  /** 메뉴 묶음 이름 — 넓은 화면에서만 (좁은 화면은 가로로 넘기는 한 줄) */
  const groupLabel = (label: string, first = false) => <p className={`hidden px-3 pb-1 text-[11px] font-semibold tracking-wide text-slate-400 lg:block ${first ? "pt-0" : "pt-4"}`}>{label}</p>;

  const sectionButton = (section: Section, label: string, Icon: typeof Inbox, badge?: number, highlight = false) => {
    const active = activeSection === section;
    return (
      <button type="button" onClick={() => { setActiveSection(section); setError(""); setNotice(""); if (section === "applications") void refreshApplications(); if (section === "blocked") void refreshBlocked(); }} aria-current={active ? "page" : undefined} className={`flex shrink-0 items-center gap-2.5 whitespace-nowrap rounded-xl px-3 py-2.5 text-[15px] lg:w-full ${active ? "bg-white font-bold text-slate-900 shadow-[0_0_0_1px_var(--color-slate-200)]" : "font-medium text-slate-600 hover:bg-white/70 hover:text-slate-900"}`}>
        <Icon className={`h-[18px] w-[18px] shrink-0 ${active ? "text-blue-600" : "text-slate-400"}`} />
        <span className="flex-1 text-left">{label}</span>
        {badge !== undefined && badge > 0 && <span className={`text-xs font-bold tabular-nums ${highlight ? "text-rose-600" : "text-slate-400"}`}>{badge}</span>}
      </button>
    );
  };

  return (
    <section className="lg:grid lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-10">
      <aside className="lg:sticky lg:top-24 lg:self-start">
        <div className="border-b border-slate-200 pb-4">
          <p className="font-display text-lg text-slate-900">{role === "teacher" ? "교사 신고 관리" : "운영진 신고 관리"}</p>
          <p className="mt-1 text-sm text-slate-600">{sessionInfo?.name ? <><strong className="font-semibold text-slate-800">{sessionInfo.name}</strong>{sessionInfo.roleLabel ? ` · ${sessionInfo.roleLabel}` : ""}</> : role === "teacher" ? `${schoolName} 교사` : "공용 운영진 계정"}</p>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {sessionInfo?.hasAccount && <button type="button" onClick={() => setShowPasswordForm((open) => !open)} aria-expanded={showPasswordForm} className="inline-flex items-center gap-1.5 text-slate-600 hover:text-slate-900"><KeyRound className="h-3.5 w-3.5" />내 비밀번호</button>}
            <button type="button" onClick={logout} className="inline-flex items-center gap-1.5 text-slate-600 hover:text-slate-900"><LogOut className="h-3.5 w-3.5" />로그아웃</button>
          </div>
          {staffPush !== null && (
            <div className="mt-2 space-y-1.5 text-sm">
              <button type="button" onClick={() => void toggleStaffPush()} disabled={staffPushBusy} aria-pressed={staffPush.on} title="담당자 칸에 내 이름이 지정되면 이 기기로 알림을 받아요" className={`inline-flex items-center gap-1.5 ${staffPush.on ? "font-semibold text-blue-700" : "text-slate-600"} hover:text-slate-900 disabled:opacity-50`}>
                {staffPushBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : staffPush.on ? <Bell className="h-3.5 w-3.5" /> : <BellOff className="h-3.5 w-3.5" />}
                {staffPush.on ? "담당 알림 받는 중" : "담당 알림 켜기"}
              </button>
              {staffPush.on && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pl-5 text-xs text-slate-600">
                  <label className="inline-flex cursor-pointer items-center gap-1.5">
                    <input type="checkbox" checked={staffPush.digest} disabled={staffPushBusy} onChange={(event) => void toggleDigest(event.target.checked)} className="h-3.5 w-3.5 accent-blue-600" />아침 요약도 받기
                  </label>
                  <button type="button" onClick={() => void tryDigest()} disabled={staffPushBusy} className="font-semibold text-blue-700 hover:underline disabled:opacity-50">지금 받아 보기</button>
                </div>
              )}
            </div>
          )}
        </div>
        <nav aria-label="운영진 메뉴" className="-mx-1 mt-3 flex gap-1 overflow-x-auto px-1 pb-1 lg:mx-0 lg:flex-col lg:overflow-visible lg:px-0">
          {groupLabel("업무", true)}
          {sectionButton("dashboard", "현황", LayoutDashboard)}
          {sectionButton("reports", "신고 관리", ShieldCheck, fresh.size > 0 ? fresh.size : undefined, true)}
          {sectionButton("workorders", "수리 작업", Hammer, facility.data?.workOrders.filter((order) => order.status !== "done" && order.status !== "cancelled").length)}
          {sectionButton("inspections", "정기 점검", ClipboardCheck, inspectionsDue, true)}
          {groupLabel("시설")}
          {sectionButton("map", "학교 지도", MapIcon)}
          {sectionButton("insights", "시설 분석", Activity)}
          {sectionButton("score", "관리 지표", Gauge)}
          {sectionButton("stats", "월별 통계", BarChart3)}
          {sectionButton("notices", "알려진 문제 안내", Megaphone)}
          {role === "staff" && groupLabel("운영")}
          {role === "staff" && sectionButton("applications", "학교 신청", Inbox, schoolApplications.filter((item) => item.status === "new").length, true)}
          {role === "staff" && sectionButton("blocked", "검토 대상 기기", Ban, blockedDevices.length)}
          {role === "staff" && sectionButton("notifications", "알림", BellRing)}
          {role === "staff" && sectionButton("templates", "자주 쓰는 문구", MessageSquareText)}
          {isAdmin && groupLabel("관리자")}
          {isAdmin && sectionButton("accounts", "계정 관리", UserCog)}
          {isAdmin && sectionButton("deleted", "삭제된 신고", ArchiveRestore)}
          {isAdmin && sectionButton("audit", "운영 기록", ScrollText)}
          {isAdmin && sectionButton("backup", "백업", DatabaseBackup)}
        </nav>
      </aside>

      <div className="mt-6 min-w-0 space-y-5 lg:mt-0">
      {showPasswordForm && <MyPasswordForm onDone={() => setShowPasswordForm(false)} />}
      <datalist id={ASSIGNEE_LIST_ID}>
        {[...assigneeNames.accounts, ...assigneeNames.used].map((name) => <option key={name} value={name} />)}
      </datalist>

      {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>}
      {notice && <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</p>}

      {activeSection === "dashboard" && <SectionTitle title="현황" />}
      {activeSection === "dashboard" && <DashboardPanel reports={displayedReports} loaded={staffReports !== null} map={facility.data?.map ?? null} workOrders={facility.data?.workOrders ?? []} role={role} inspectionsDue={inspectionsDue} onOpenReport={openReport} onShowReports={showReports} onGo={goSection} />}

      {activeSection === "workorders" && <SectionTitle title="수리 작업" />}
      {activeSection === "workorders" && withFacility((data) => <WorkOrdersPanel schoolId={schoolId} schoolName={schoolName} data={data} reports={displayedReports} canDelete={role === "staff" && Boolean(sessionInfo?.hasAccount)} assigneeListId={ASSIGNEE_LIST_ID} prefill={workOrderPrefill} onPrefillUsed={clearWorkOrderPrefill} openOrderId={workOrderOpenId} onOrderOpened={clearWorkOrderOpenId} onSaved={facility.putOrder} onDeleted={facility.dropOrder} onReportsChanged={() => void afterChange()} onOpenReport={openReport} />)}

      {activeSection === "map" && <SectionTitle title="학교 지도" />}
      {activeSection === "map" && withFacility((data) => <FacilityMapPanel schoolId={schoolId} data={data} reports={displayedReports} onMapSaved={facility.setMap} onReload={() => void facility.reload()} onOpenReport={openReport} />)}

      {activeSection === "insights" && <SectionTitle title="시설 분석" />}
      {activeSection === "insights" && withFacility((data) => <FacilityInsightsPanel schoolId={schoolId} data={data} reports={displayedReports} loaded={staffReports !== null} inspections={inspections} multiRoomLocationIds={facility.multiRoomLocationIds} onOpenReport={openReport} onInspectionAdded={refreshInspections} />)}

      {activeSection === "score" && <SectionTitle title="관리 지표" />}
      {activeSection === "score" && <SafetyScorePanel schoolName={schoolName} reports={displayedReports} loaded={staffReports !== null} inspections={inspections} canCompare={role === "staff"} />}

      {activeSection === "stats" && <SectionTitle title="월별 통계" />}
      {activeSection === "stats" && <StaffStatsPanel schoolId={schoolId} schoolName={schoolName} reports={displayedReports} canNotify={role === "staff"} />}

      {activeSection === "inspections" && <SectionTitle title="정기 점검" />}
      {activeSection === "inspections" && <StaffInspectionsPanel schoolId={schoolId} onDueCount={setInspectionsDue} onItems={setInspections} onReportCreated={(id) => { void afterChange().then(() => { setActiveSection("reports"); openReport(id); }); }} />}

      {activeSection === "notices" && <SectionTitle title="알려진 문제 안내" />}
      {activeSection === "notices" && <StaffNoticesPanel schoolId={schoolId} onChanged={onRefresh} />}

      {role === "staff" && activeSection === "notifications" && <SectionTitle title="알림" />}
      {role === "staff" && activeSection === "notifications" && <NotificationSettingsPanel schoolId={schoolId} schoolName={schoolName} />}

      {role === "staff" && activeSection === "templates" && <SectionTitle title="자주 쓰는 문구" />}
      {role === "staff" && activeSection === "templates" && <ReplyTemplatesPanel templates={templates} onSaved={setTemplates} />}

      {isAdmin && activeSection === "accounts" && <StaffAccountsPanel onRolesChanged={() => { fetch("/api/staff/session").then((res) => res.json()).then((json) => { applySession(json); }).catch(() => undefined); }} />}

      {isAdmin && activeSection === "deleted" && <SectionTitle title="삭제된 신고" />}
      {isAdmin && activeSection === "deleted" && <StaffDeletedReportsPanel schoolId={schoolId} schoolName={schoolName} canPurge={Boolean(sessionInfo?.hasAccount)} onRestored={() => void afterChange()} />}

      {isAdmin && activeSection === "audit" && <SectionTitle title="운영 기록" />}
      {isAdmin && activeSection === "audit" && <StaffAuditPanel />}

      {isAdmin && activeSection === "backup" && <SectionTitle title="백업" />}
      {isAdmin && activeSection === "backup" && <StaffBackupPanel isOwner={Boolean(sessionInfo?.isOwner)} onRestored={() => { void afterChange(); void facility.reload(); refreshInspections(); }} />}

      {role === "staff" && activeSection === "blocked" && <div className="space-y-3">
        <SectionTitle title="검토 대상 기기" />
        <p className="text-sm leading-relaxed text-slate-600">장난 신고로 처리한 신고의 접수 기기입니다. 이 기기에서 오는 신고는 막지 않고 <strong>공개 전에 운영진 검토</strong>를 거칩니다. 짧은 시간에 여러 건을 보낸 기기의 신고도 자동으로 검토 대기가 됩니다.</p>
        {blockedDevices.length === 0 ? <p className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">검토 대상 기기가 없습니다.</p> : blockedDevices.map((device) => (
          <article key={device.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-sm"><p className="font-mono text-xs text-slate-500">기기 {device.id}…</p><p className="mt-1 font-semibold text-slate-800">{device.reason}{device.reportId ? ` · ${device.reportId}` : ""}</p><p className="mt-0.5 text-xs text-slate-500">{new Date(device.until).toLocaleDateString("ko-KR")}까지</p></div>
            <button type="button" onClick={() => void unblockDevice(device)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700">검토 해제</button>
          </article>
        ))}
      </div>}

      {role === "staff" && activeSection === "applications" && <div className="space-y-3">
        <SectionTitle title="학교 신청" />
        {customSchools.length > 0 && <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900"><SchoolIcon className="h-4 w-4" /> 화면에서 등록한 학교</h2>
          <ul className="mt-3 divide-y divide-slate-100">{customSchools.map((school) => <li key={school.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"><span><strong className="text-slate-900">{school.schoolName}</strong> <span className="font-mono text-xs text-slate-500">{school.id}</span> · <span className={school.supportStatus === "active" ? "text-emerald-700" : "text-slate-400"}>{school.supportStatus === "active" ? "지원 중" : "지원 중지"}</span></span>{school.supportStatus === "active" && <button type="button" onClick={() => void stopSchool(school)} className="rounded-lg border border-rose-200 px-2.5 py-1.5 text-xs font-bold text-rose-700">지원 중지</button>}</li>)}</ul>
        </div>}
        {schoolApplications.length === 0 ? <p className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">접수된 학교 추가 신청이 없습니다.</p> : schoolApplications.map((application) => <article key={application.id} className="rounded-2xl border border-slate-200 bg-white p-5">
          <div className="flex flex-wrap items-start justify-between gap-3"><div><div className="flex flex-wrap items-center gap-2"><h2 className="font-display text-lg text-slate-900">{application.schoolName}</h2><span className={`text-sm font-semibold ${application.status === "new" ? "text-amber-700" : "text-emerald-700"}`}>{application.status === "new" ? "새 신청" : "확인 완료"}</span>{application.registeredSchoolId && <span className="text-sm font-semibold text-blue-700">등록됨 · {application.registeredSchoolId}</span>}</div><p className="mt-1 text-xs text-slate-500">{application.id} · {new Date(application.createdAt).toLocaleString("ko-KR")}</p></div><div className="flex flex-wrap gap-2">{!application.registeredSchoolId && <button type="button" onClick={() => setRegisteringId(registeringId === application.id ? null : application.id)} className="rounded-lg bg-blue-700 px-3 py-2 text-xs font-bold text-white">{registeringId === application.id ? "등록 취소" : "승인하고 학교 등록"}</button>}<button type="button" onClick={() => void updateApplicationStatus(application)} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold text-slate-700">{application.status === "new" ? "확인 완료로 표시" : "새 신청으로 표시"}</button><button type="button" onClick={() => void deleteApplication(application)} className="rounded-lg border border-rose-200 px-3 py-2 text-xs font-bold text-rose-700">삭제</button></div></div>
          <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2"><div><dt className="text-xs font-semibold text-slate-500">주소 또는 지역</dt><dd className="mt-1 text-slate-800">{application.address}</dd></div><div><dt className="text-xs font-semibold text-slate-500">공식 홈페이지</dt><dd className="mt-1"><a href={application.website} target="_blank" rel="noreferrer" className="break-all text-blue-700 underline">{application.website}</a></dd></div><div className="sm:col-span-2"><dt className="text-xs font-semibold text-slate-500">신청 사유</dt><dd className="mt-1 whitespace-pre-wrap leading-relaxed text-slate-800">{application.reason}</dd></div>{application.requests && <div className="sm:col-span-2"><dt className="text-xs font-semibold text-slate-500">추가 요청</dt><dd className="mt-1 whitespace-pre-wrap leading-relaxed text-slate-800">{application.requests}</dd></div>}{application.replyEmail && <div><dt className="text-xs font-semibold text-slate-500">회신 이메일</dt><dd className="mt-1"><a href={`mailto:${application.replyEmail}`} className="text-blue-700 underline">{application.replyEmail}</a></dd></div>}</dl>
          {registeringId === application.id && <form onSubmit={(event) => registerSchool(event, application)} className="mt-4 grid gap-3 rounded-xl border border-blue-100 bg-blue-50/60 p-4 sm:grid-cols-2">
            <p className="text-xs leading-relaxed text-blue-900 sm:col-span-2">공식 홈페이지에서 학교 정보를 확인한 뒤 등록하세요. 등록하면 재배포 없이 학교 선택 화면에 바로 나타나고, 위치는 기본 유형(교실·화장실 등)이 "확인 필요" 상태로 제공됩니다.</p>
            <label className="text-xs font-semibold text-slate-700">학교 ID (영문 소문자·숫자·하이픈)<input name="id" required defaultValue={suggestSchoolId(application.website)} pattern="[a-z0-9][a-z0-9\-]{1,39}" placeholder="예: gm-h" className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm" /></label>
            <label className="text-xs font-semibold text-slate-700">학교 공식 명칭<input name="schoolName" required maxLength={100} defaultValue={application.schoolName} className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" /></label>
            <label className="text-xs font-semibold text-slate-700">공식 홈페이지<input name="officialWebsite" type="url" required defaultValue={application.website} className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" /></label>
            <label className="text-xs font-semibold text-slate-700">주소<input name="address" required maxLength={200} defaultValue={application.address} className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" /></label>
            <label className="text-xs font-semibold text-slate-700">고등학교 유형 (고등학교만)<select name="highSchoolType" defaultValue="" className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"><option value="">해당 없음</option><option value="일반고">일반고</option><option value="특성화고">특성화고</option><option value="특목고">특목고</option></select></label>
            <div className="flex items-end"><button disabled={busyId === application.id} className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-60">{busyId === application.id && <Loader2 className="h-4 w-4 animate-spin" />}학교 등록</button></div>
          </form>}
        </article>)}
      </div>}

      {activeSection === "reports" && <>
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div>
          <h1 className="text-[26px] leading-snug text-slate-900">신고 관리</h1>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
            <span className="inline-flex items-center gap-1"><RefreshCw className="h-3 w-3" />30초마다 자동 갱신{lastSyncedAt ? ` · 마지막 ${lastSyncedAt.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}` : ""}</span>
            <button type="button" onClick={() => void refreshStaffReports()} className="font-semibold text-blue-700 hover:underline">지금 새로고침</button>
          </p>
        </div>
        <button type="button" onClick={exportCsv} disabled={visibleReports.length === 0} className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-semibold text-slate-700 hover:border-slate-400 disabled:opacity-50"><Download className="h-4 w-4 text-slate-500" /> 보이는 목록 CSV</button>
      </div>

      <nav aria-label="신고 분류" className="-mx-1 flex gap-5 overflow-x-auto border-b border-slate-200 px-1">
        {reportTabs.map((tab) => {
          const active = statusFilter === tab.filter;
          const count = summary[tab.filter] ?? 0;
          const alert = (tab.filter === "overdue" || tab.filter === "moderation-held" || tab.filter === "recurring") && count > 0;
          return (
            <button key={tab.filter} type="button" onClick={() => setStatusFilter(tab.filter)} aria-pressed={active} className={`-mb-px flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-[3px] pb-2.5 pt-1 text-[15px] ${active ? "border-blue-600 font-bold text-slate-900" : "border-transparent font-medium text-slate-500 hover:text-slate-800"}`}>
              {tab.label}
              <span className={`text-sm tabular-nums ${alert ? "font-bold text-rose-600" : active ? "font-bold text-blue-700" : "text-slate-400"}`}>{count}</span>
            </button>
          );
        })}
      </nav>

      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <label className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="접수번호, 내용, 위치, 담당자로 찾기" className="h-10 w-full pl-9 pr-3 text-sm" aria-label="신고 검색" />
        </label>
        <div className="flex gap-2">
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} className="h-10 min-w-0 flex-1 px-3 text-sm sm:flex-none" aria-label="상태 필터">
            {reportTabs.map((tab) => <option key={tab.filter} value={tab.filter}>{tab.label}</option>)}
            <optgroup label="처리 상태">{Object.entries(STATUS_MAP).map(([key, value]) => <option key={key} value={key}>{value.label}</option>)}</optgroup>
          </select>
          <select value={riskFilter} onChange={(event) => setRiskFilter(event.target.value)} className="h-10 min-w-0 flex-1 px-3 text-sm sm:flex-none" aria-label="위험도 필터">
            <option value="all">모든 위험도</option>{Object.keys(RISK_LEVEL_MAP).map((level) => <option key={level} value={level}>{level}</option>)}
          </select>
          <select value={sortMode} onChange={(event) => setSortMode(event.target.value as typeof sortMode)} className="h-10 min-w-0 flex-1 px-3 text-sm sm:flex-none" aria-label="정렬">
            <option value="risk">위험도 순</option><option value="deadline">기한 임박 순</option><option value="metoo">공감 많은 순</option>
          </select>
        </div>
      </div>

      {fresh.size > 0 && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-900">
          <span><strong>{[freshNew ? `새 신고 ${freshNew}건` : null, freshFollowups ? `학생 추가 설명 ${freshFollowups}건` : null].filter(Boolean).join(" · ")}</strong>이 들어왔습니다. 목록에 표시했습니다.</span>
          <button type="button" onClick={() => setFresh(new Map())} className="rounded-lg border border-blue-200 bg-white px-3 py-1.5 text-xs font-bold text-blue-800">모두 확인</button>
        </div>
      )}

      {displayedReports.length === 0 ? <p className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-slate-500">접수된 신고가 없습니다.</p> : visibleReports.length === 0 ? <p className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-slate-500">{statusFilter === "open" && !search && riskFilter === "all" ? "처리할 신고가 없습니다. 모두 처리했어요." : statusFilter === "mine" && !search && riskFilter === "all" ? `담당자가 '${myName}'인 처리할 신고가 없습니다.` : "조건에 맞는 신고가 없습니다."}</p> : (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
          <StaffReportListHeader
            allChecked={checkableVisible.length > 0 && checkedVisible.length === checkableVisible.length}
            someChecked={checkedVisible.length > 0}
            onCheckAll={(checked) => setCheckedIds((current) => {
              const next = new Set(current);
              for (const report of checkableVisible) { if (checked) next.add(report.id); else next.delete(report.id); }
              return next;
            })}
          />
          <ul className="divide-y divide-slate-100">
            {visibleReports.map((report) => <StaffReportRow key={report.id} report={report} fresh={fresh.get(report.id)} selected={report.id === selectedId} onOpen={() => openReport(report.id)} checked={checkedIds.has(report.id)} onCheck={(checked) => setChecked(report.id, checked)} />)}
          </ul>
        </div>
      )}
      <p className="text-xs text-slate-500">{visibleReports.length}건 · 처리 기한은 접수부터 긴급 1일 · 높음 3일 · 중간 7일 · 낮음 14일</p>

      {checkedVisible.length > 0 && (
        <div role="region" aria-label="여러 건 한 번에 처리" className="sticky bottom-24 z-10 flex flex-wrap items-center gap-2 rounded-2xl border border-blue-200 bg-white p-3 shadow-[0_8px_24px_rgba(15,23,42,0.12)] md:bottom-4">
          <strong className="px-1 text-sm text-slate-900">{checkedVisible.length}건 선택</strong>
          <select value={bulkStatus} onChange={(event) => setBulkStatus(event.target.value)} aria-label="바꿀 처리 상태" className="h-10 min-w-0 flex-1 px-3 text-sm sm:flex-none">
            <option value="">상태는 그대로</option>
            {Object.entries(STATUS_MAP).map(([key, value]) => <option key={key} value={key}>상태: {value.label}</option>)}
          </select>
          <input value={bulkAssignee} onChange={(event) => setBulkAssignee(event.target.value)} list={ASSIGNEE_LIST_ID} autoComplete="off" maxLength={100} placeholder="담당자 (비우면 그대로)" aria-label="바꿀 담당자" className="h-10 min-w-0 flex-1 px-3 text-sm" />
          <button type="button" onClick={() => void applyBulk()} disabled={bulkBusy || (!bulkStatus && !bulkAssignee.trim())} className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-blue-600 px-4 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50">{bulkBusy && <Loader2 className="h-4 w-4 animate-spin" />}한 번에 바꾸기</button>
          <button type="button" onClick={() => setCheckedIds(new Set())} className="h-10 rounded-xl px-3 text-sm font-semibold text-slate-500 hover:text-slate-800">선택 해제</button>
        </div>
      )}
      </>}

      {selectedReport && (
        <StaffReportDrawer
          report={selectedReport}
          position={selectedIndex >= 0 ? { index: selectedIndex, total: visibleReports.length } : null}
          onPrev={selectedIndex > 0 ? () => openReport(visibleReports[selectedIndex - 1].id) : undefined}
          onNext={selectedIndex >= 0 && selectedIndex < visibleReports.length - 1 ? () => openReport(visibleReports[selectedIndex + 1].id) : undefined}
          onClose={closeReport}
          role={role}
          canDelete={canDelete}
          deleteHint={deleteHint}
          busy={busyId === selectedReport.id}
          error={error}
          notice={notice}
          onSave={(event) => saveReport(event, selectedReport)}
          onModerate={(action) => void moderate(selectedReport, action)}
          onSpam={() => void markSpam(selectedReport)}
          onDelete={(event) => void deleteReport(event, selectedReport)}
          onPrint={() => printWorkOrder(selectedReport)}
          templates={templates}
          mergeCandidates={displayedReports.filter((item) => item.visibility !== "private")}
          onMerge={(targetId) => void mergeReport(selectedReport, targetId)}
          onMakePrivate={() => void makePrivate(selectedReport)}
          notes={{
            busy: noteBusy,
            myAccountId: sessionInfo?.accountId ?? null,
            isAdmin,
            onAdd: (text) => addNote(selectedReport, text),
            onDelete: (noteId) => void deleteNote(selectedReport, noteId),
          }}
          onOpenReport={openReport}
          assigneeListId={ASSIGNEE_LIST_ID}
          myName={myName}
          photoBusy={photoBusy}
          onUploadPhotos={(files) => void uploadResolutionPhotos(selectedReport, files)}
          onDeletePhoto={(url) => void deleteResolutionPhoto(selectedReport, url)}
          facility={<ReportFacilityBox schoolId={schoolId} report={selectedReport} reports={displayedReports} facility={facility} onReportChanged={() => void afterChange()} onCreateWorkOrder={openWorkOrderDraft} onOpenWorkOrder={openWorkOrder} onOpenReport={openReport} />}
        />
      )}
      </div>
    </section>
  );
}
