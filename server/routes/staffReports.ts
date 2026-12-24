/**
 * 운영진·교사 신고 관리
 *
 * 목록, 처리 상태·담당·답변·조치 예정일, 여러 건 한꺼번에 처리, 같은 신고 합치기, 학교만 보기, 내부 메모,
 * 고친 뒤 사진, 답변 문구, 삭제·되살리기, 장난 신고 처리와 공개 보류 검토.
 * 교사는 자기 학교 신고만 다룬다(requireReportManager).
 */

import crypto from "crypto";
import { safeError } from "../api/serverSecurity";
import type { StoredReport, StaffNote, ReplyTemplate } from "../types";
import { addHistory, allPhotosOf, applyStatus, applyAssignee, STATUS_VALUES } from "../reportRules";
import { blockUntil } from "../api/abuseGuard";
import { maskProfanity } from "../../src/security/profanityFilter";
import { type StoredPhoto, PHOTO_ID_PATTERN } from "../api/photoStore";
import { type ReportEdits, mergeReportEdits } from "../api/reportEdits";
import { plannedDateError, kstToday } from "../../src/utils/plannedDate";
import { isAdminRole } from "../api/staffAuth";
import type { RouteContext } from "./context";

/** 신고 하나의 내부 메모 수·글자 수 */
const MAX_STAFF_NOTES = 50;
const MAX_STAFF_NOTE_LENGTH = 500;

/** 고친 뒤 사진 수 */
const MAX_RESOLUTION_PHOTOS = 3;

/** 처리 상태 이름 — 운영 기록에 남길 때 쓴다 */
const STATUS_LABEL_KO: Record<string, string> = { pending: "접수 대기", reviewing: "확인 중", assigned: "담당자 배정", scheduled: "조치 예정", in_progress: "처리 중", completed: "처리 완료" };

/** 답변 문구 수 */
const MAX_REPLY_TEMPLATES = 40;

export function registerStaffReportRoutes(ctx: RouteContext) {
  const {
    app, findSchool, deletedPhotoRetentionDays: DELETED_PHOTO_RETENTION_DAYS, withDocLock, loadAllReports,
    loadReports, loadReplyTemplates, loadSettings: loadNotificationSettings,
    saveSettings: saveNotificationSettings, storeSchemaHint: STORE_SCHEMA_HINT, loadBlockedReporters,
    saveBlockedReporters, loadStaffAccounts, audit, notifyReporter, notifyMergedReporters, notifyMeTooDevices,
    notifyAssignee, withReportsLock, saveReports, parseIncomingPhotos, uploadPhotos, removePhotos, sessionOf,
    requireStaff, requireAdmin, requireReportManager, historyActor, requirePersonalAccount, deletedByOf,
    reportsChanged, toPublicReport, toStaffReport,
  } = ctx;

  app.get("/api/staff/moderation", (req, res) => {
    if (!requireStaff(req, res)) return;
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const held = loadAllReports().filter((report) => !report.deletedAt && report.schoolId === school.id && report.moderationStatus === "held");
    return res.json({ ok: true, data: held.map((report) => ({ ...toPublicReport(report), moderationReason: report.moderationReason ?? null, attachmentName: report.attachmentName ?? null })) });
  });

  app.patch("/api/staff/reports/:id/moderation", async (req, res) => {
    const session = requireStaff(req, res);
    if (!session) return;
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const action = req.body?.action;
    if (action !== "approve" && action !== "reject") return safeError(res, 400, "검토 작업이 올바르지 않습니다.");
    // 공개하지 않고 지우는 것도 삭제다. 누가 지웠는지 남도록 개인 계정으로만 한다.
    if (action === "reject" && !requirePersonalAccount(session, res)) return;
    let found: StoredReport | null;
    try {
      found = await withReportsLock(async () => {
        const all = loadAllReports();
        const report = all.find((item) => item.id === req.params.id && item.schoolId === school.id && !item.deletedAt && item.moderationStatus === "held");
        if (!report) return null;
        const now = new Date().toISOString();
        if (action === "approve") {
          report.moderationStatus = "approved";
          report.moderationReason = null;
        } else {
          // 사진은 다른 삭제와 같이 보관 기간 동안 비공개로 남겼다가 지운다. 삭제된 신고의 사진은 아무도 열 수 없다.
          report.deletedAt = now;
          report.deletedBy = deletedByOf(session);
          report.deleteReason = `검토 후 삭제${report.moderationReason ? ` (${report.moderationReason})` : ""}`;
        }
        report.updatedAt = now;
        addHistory(report, { ...historyActor(session), action: "moderation", from: "held", to: action === "approve" ? "approved" : "deleted" }, now);
        await saveReports(all);
        return report;
      });
    } catch (err) {
      return safeError(res, 500, "신고 검토 상태를 저장하지 못했습니다.", err);
    }
    if (!found) return safeError(res, 404, "검토 대기 신고를 찾을 수 없습니다.");
    reportsChanged();
    audit(session, action === "approve" ? "report.approve" : "report.reject", req.params.id, school.schoolName);
    if (action === "approve") notifyReporter(found, { published: true });
    return res.json({ ok: true });
  });

  /** 운영진·교사 화면의 신고 목록. 운영진은 공개 보류 신고까지 함께 받는다. */
  app.get("/api/staff/reports", (req, res) => {
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const session = requireReportManager(req, res, school.id);
    if (!session) return;
    const isStaff = session.role !== "teacher";
    const all = loadAllReports();
    const blocked = loadBlockedReporters();
    const scoped = all.filter((report) => !report.deletedAt && report.schoolId === school.id && (isStaff || report.moderationStatus !== "held"));
    return res.json({ ok: true, data: scoped.map((report) => toStaffReport(report, all, blocked)) });
  });

  /**
   * 장난 신고 처리 — 신고를 지우고, 접수한 기기의 이후 신고를 일정 기간 공개 보류로 돌린다.
   * 접수 자체를 막지는 않는다. 진짜 위험 신고일 수 있으므로 운영진이 확인한 뒤 공개한다.
   */
  app.post("/api/staff/reports/:id/spam", async (req, res) => {
    const session = requireStaff(req, res);
    if (!session) return;
    if (!requirePersonalAccount(session, res)) return;
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    let reporterHash: string | null = null;
    try {
      const found = await withReportsLock(async () => {
        const all = loadAllReports();
        const report = all.find((item) => item.id === req.params.id && item.schoolId === school.id && !item.deletedAt);
        if (!report) return false;
        const now = new Date().toISOString();
        // 사진은 바로 지우지 않는다. 되살릴 수 있도록 일정 기간 남겨 두었다가 지운다 (purgeDeletedPhotos).
        report.deletedAt = now;
        report.deletedBy = deletedByOf(session);
        report.deleteReason = "장난 신고로 처리";
        report.updatedAt = now;
        addHistory(report, { ...historyActor(session), action: "spam", to: "deleted" }, now);
        reporterHash = report.reporterHash ?? null;
        await saveReports(all);
        return true;
      });
      if (!found) return safeError(res, 404, "해당 신고를 찾을 수 없습니다.");
    } catch (err) {
      return safeError(res, 500, "장난 신고 처리를 저장하지 못했습니다.", err);
    }
    reportsChanged();
    audit(session, "report.spam", req.params.id, school.schoolName);

    // 기기 정보가 없는 과거 신고는 지우기만 한다.
    if (!reporterHash) return res.json({ ok: true, blocked: false });
    try {
      const hash: string = reporterHash;
      await withDocLock("blocked_reporters", async () => {
        const list = loadBlockedReporters().filter((entry) => entry.hash !== hash);
        list.push({ hash, until: blockUntil(), reason: "운영진이 장난 신고로 처리", reportId: req.params.id, createdAt: new Date().toISOString() });
        await saveBlockedReporters(list);
      });
      return res.json({ ok: true, blocked: true });
    } catch (err) {
      console.error("[abuse] 차단 목록 저장 실패:", err);
      return res.status(207).json({ ok: true, blocked: false, warning: STORE_SCHEMA_HINT });
    }
  });

  /**
   * 신고 삭제 — 운영진(개인 계정)만, 사유를 꼭 적는다. 누가 언제 왜 지웠는지 처리 이력과 운영 기록에 남는다.
   * 기록은 지우지 않고 '삭제됨' 표시만 한다. 관리자는 '삭제된 신고' 에서 되살릴 수 있다.
   */
  app.delete("/api/staff/reports/:id", async (req, res) => {
    const session = requireStaff(req, res);
    if (!session) return;
    if (!requirePersonalAccount(session, res)) return;
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim() : "";
    if (reason.length < 2 || reason.length > 300) return safeError(res, 400, "삭제 사유를 2~300자로 적어주세요.");
    try {
      const found = await withReportsLock(async () => {
        const all = loadAllReports();
        const report = all.find((item) => item.id === req.params.id && item.schoolId === school.id && !item.deletedAt);
        if (!report) return false;
        const now = new Date().toISOString();
        report.deletedAt = now;
        report.deletedBy = deletedByOf(session);
        report.deleteReason = reason;
        report.updatedAt = now;
        addHistory(report, { ...historyActor(session), action: "delete", to: reason }, now);
        await saveReports(all);
        return true;
      });
      if (!found) return safeError(res, 404, "해당 신고를 찾을 수 없습니다.");
    } catch (err) {
      return safeError(res, 500, "신고를 삭제하지 못했습니다.", err);
    }
    reportsChanged();
    audit(session, "report.delete", req.params.id, `${school.schoolName} · ${reason}`);
    return res.json({ ok: true });
  });

  /** 삭제된 신고 목록 (관리자). 누가 언제 왜 지웠는지와 사진을 언제까지 되살릴 수 있는지 보여 준다. */
  app.get("/api/staff/deleted-reports", (req, res) => {
    if (!requireAdmin(req, res)) return;
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const deleted = loadAllReports()
      .filter((report) => report.deletedAt && report.schoolId === school.id)
      .sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)));
    return res.json({
      ok: true,
      data: deleted.map((report) => ({
        id: report.id,
        title: maskProfanity(report.title ?? "").text,
        description: maskProfanity(report.description).text,
        location: [report.locationType ?? report.location, report.locationDetail, report.buildingName, report.floor, report.roomName].filter(Boolean).join(" · "),
        category: report.category,
        createdAt: report.createdAt,
        deletedAt: report.deletedAt,
        deletedBy: report.deletedBy ?? null,
        deleteReason: report.deleteReason ?? null,
        photoCount: allPhotosOf(report).length,
        photosKeptUntil: allPhotosOf(report).length > 0
          ? new Date(Date.parse(report.deletedAt as string) + DELETED_PHOTO_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString()
          : null,
        history: report.history ?? [],
      })),
    });
  });

  /** 삭제한 신고 되살리기 (관리자). 사진 보관 기간이 지났으면 글만 돌아온다. */
  app.post("/api/staff/reports/:id/restore", async (req, res) => {
    const session = requireAdmin(req, res);
    if (!session) return;
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    try {
      const found = await withReportsLock(async () => {
        const all = loadAllReports();
        const report = all.find((item) => item.id === req.params.id && item.schoolId === school.id && item.deletedAt);
        if (!report) return false;
        const now = new Date().toISOString();
        addHistory(report, { ...historyActor(session), action: "restore", from: report.deleteReason ?? "삭제됨", to: "되살림" }, now);
        report.deletedAt = null;
        report.deletedBy = null;
        report.deleteReason = null;
        report.updatedAt = now;
        // 합쳤던 중복 신고면 원래 신고의 합침 목록에서 뺀다. 옮겨 둔 공감은 그대로 둔다.
        if (report.mergedInto) {
          const target = all.find((item) => item.id === report.mergedInto);
          if (target?.mergedFrom) target.mergedFrom = target.mergedFrom.filter((id) => id !== report.id);
          report.mergedInto = null;
        }
        await saveReports(all);
        return true;
      });
      if (!found) return safeError(res, 404, "삭제된 신고를 찾을 수 없습니다.");
    } catch (err) {
      return safeError(res, 500, "신고를 되살리지 못했습니다.", err);
    }
    reportsChanged();
    audit(session, "report.restore", req.params.id, school.schoolName);
    return res.json({ ok: true });
  });

  /**
   * 영구 삭제 (관리자, 개인 계정) — 신고를 저장소에서 완전히 지우고 사진도 지운다. 되돌릴 수 없다.
   * 개인정보가 담긴 신고의 완전 삭제 요청을 처리할 때 쓴다. 먼저 삭제(휴지통)된 신고만 지울 수 있다.
   */
  app.delete("/api/staff/deleted-reports/:id", async (req, res) => {
    const session = requireAdmin(req, res);
    if (!session) return;
    if (!requirePersonalAccount(session, res)) return;
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    let removedPhotos: StoredPhoto[] = [];
    try {
      const found = await withReportsLock(async () => {
        const all = loadAllReports();
        const report = all.find((item) => item.id === req.params.id && item.schoolId === school.id && item.deletedAt);
        if (!report) return false;
        removedPhotos = allPhotosOf(report);
        await saveReports(all.filter((item) => item !== report));
        return true;
      });
      if (!found) return safeError(res, 404, "삭제된 신고를 찾을 수 없습니다.");
    } catch (err) {
      return safeError(res, 500, "신고를 영구 삭제하지 못했습니다.", err);
    }
    await removePhotos(removedPhotos);
    audit(session, "report.purge", req.params.id, school.schoolName);
    return res.json({ ok: true });
  });

  /** 공개 보류 중인 기기 목록. 기기 해시 원문 대신 앞부분만 보여 준다. */
  app.get("/api/staff/blocked-reporters", (req, res) => {
    if (!requireStaff(req, res)) return;
    return res.json({
      ok: true,
      data: loadBlockedReporters().map((entry) => ({
        id: entry.hash.slice(0, 12),
        until: entry.until,
        reason: entry.reason,
        reportId: entry.reportId,
        createdAt: entry.createdAt,
      })),
    });
  });

  app.delete("/api/staff/blocked-reporters/:id", async (req, res) => {
    const session = requireStaff(req, res);
    if (!session) return;
    const id = String(req.params.id);
    if (!/^[a-f0-9]{12}$/.test(id)) return safeError(res, 400, "요청이 올바르지 않습니다.");
    try {
      const found = await withDocLock("blocked_reporters", async () => {
        const list = loadBlockedReporters();
        const remaining = list.filter((entry) => !entry.hash.startsWith(id));
        if (remaining.length === list.length) return false;
        await saveBlockedReporters(remaining);
        return true;
      });
      if (!found) return safeError(res, 404, "보류 중인 기기를 찾을 수 없습니다.");
    } catch (err) {
      return safeError(res, 500, STORE_SCHEMA_HINT, err);
    }
    audit(session, "device.unblock", `기기 ${id}…`);
    return res.json({ ok: true });
  });

  app.patch("/api/staff/reports/:id", async (req, res) => {
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const session = requireReportManager(req, res, school.id);
    if (!session) return;
    const { id } = req.params;
    const body = req.body || {};
    const allowedStatuses = ["pending", "reviewing", "assigned", "scheduled", "in_progress", "completed"];
    if (typeof body.status !== "string" || !allowedStatuses.includes(body.status)) {
      return safeError(res, 400, "처리 상태가 올바르지 않습니다.");
    }
    const assignee = typeof body.assignee === "string" ? body.assignee.trim() : "";
    const resolutionNote = typeof body.resolutionNote === "string" ? body.resolutionNote.trim() : "";
    // 필드를 보내지 않은 예전 화면에서 저장해도 기존 답변이 지워지지 않게 한다.
    const reporterReply = typeof body.reporterReply === "string" ? body.reporterReply.trim() : undefined;
    if (assignee.length > 100 || resolutionNote.length > 1000 || (reporterReply?.length ?? 0) > 1000) {
      return safeError(res, 400, "담당자, 처리 메모 또는 학생 답변이 너무 깁니다.");
    }
    // 조치 예정일 — 보내지 않으면(예전 화면) 그대로 두고, 빈 값이면 지운다.
    if (body.plannedDate !== undefined && body.plannedDate !== null && typeof body.plannedDate !== "string") return safeError(res, 400, "조치 예정일 형식이 올바르지 않습니다.");
    const plannedDate: string | null | undefined = body.plannedDate === undefined ? undefined : (body.plannedDate ?? "").trim() || null;
    const sent: ReportEdits = { status: body.status, assignee, plannedDate, resolutionNote, reporterReply };
    const actor = historyActor(session);
    let outcome: { error: 404 | 409 } | { error: "conflict"; fields: string[] } | { error: 400; message: string } | { report: StoredReport; all: StoredReport[]; statusFrom: string; replied: boolean; assigned: boolean; planned: string | null };
    try {
      outcome = await withReportsLock(async () => {
        const all = loadAllReports();
        const report = all.find((item) => item.id === id && item.schoolId === school.id && !item.deletedAt);
        if (!report) return { error: 404 as const };
        if (report.moderationStatus === "held") return { error: 409 as const };
        const { edits, conflicts } = mergeReportEdits(sent, body.base, report);
        if (conflicts.length) return { error: "conflict" as const, fields: conflicts };
        if (edits.plannedDate) {
          const problem = plannedDateError(edits.plannedDate, kstToday(), report.plannedDate ?? null);
          if (problem) return { error: 400 as const, message: problem };
        }

        const now = new Date().toISOString();
        const statusFrom = report.status;
        let replied = false;
        let planned: string | null = null;
        if (edits.status !== undefined) applyStatus(report, edits.status as StoredReport["status"], actor, now);
        const assigned = edits.assignee !== undefined && applyAssignee(report, edits.assignee ?? "", actor, now);
        if (edits.plannedDate !== undefined && (report.plannedDate ?? null) !== edits.plannedDate) {
          addHistory(report, { ...actor, action: "plan", from: report.plannedDate ?? null, to: edits.plannedDate }, now);
          report.plannedDate = edits.plannedDate;
          planned = edits.plannedDate;
        }
        if (edits.reporterReply !== undefined && (report.reporterReply ?? "") !== edits.reporterReply) {
          addHistory(report, { ...actor, action: "reply", to: edits.reporterReply ? "작성" : "삭제" }, now);
          report.reporterReply = edits.reporterReply || null;
          report.reporterReplyAt = edits.reporterReply ? now : null;
          replied = Boolean(edits.reporterReply);
        }
        if (edits.resolutionNote !== undefined) report.resolutionNote = edits.resolutionNote || null;
        report.updatedAt = now;
        await saveReports(all);
        return { report, all, statusFrom, replied, assigned, planned };
      });
    } catch (err) {
      return safeError(res, 500, "신고 처리 상태를 저장하지 못했습니다.", err);
    }
    if ("error" in outcome) {
      if (outcome.error === 400) return safeError(res, 400, outcome.message);
      if (outcome.error === "conflict") return safeError(res, 409, `그사이 다른 사람이 ${outcome.fields.join(", ")} 칸을 바꿨습니다. 쓰던 내용을 복사해 두고 새로고침한 뒤 다시 저장해주세요.`);
      return outcome.error === 404
        ? safeError(res, 404, "해당 신고를 찾을 수 없습니다.")
        : safeError(res, 409, "먼저 안전성 검토에서 신고를 승인해주세요.");
    }
    reportsChanged();
    const statusChange = { from: outcome.statusFrom, to: outcome.report.status };
    notifyReporter(outcome.report, { status: statusChange, reply: outcome.replied, planned: outcome.planned });
    notifyMergedReporters(outcome.report, outcome.all, { status: statusChange, planned: outcome.planned });
    if (outcome.statusFrom !== "completed" && outcome.report.status === "completed") notifyMeTooDevices(outcome.report);
    if (outcome.assigned) notifyAssignee(outcome.report, session);
    return res.json({ ok: true, data: toStaffReport(outcome.report, outcome.all, loadBlockedReporters()) });
  });

  /**
   * 여러 신고 한 번에 처리 — 고른 신고들의 상태나 담당자를 함께 바꾼다. 보내지 않은 항목은 그대로 둔다.
   * 공개 보류 중이거나 지워진 신고는 건너뛴다. 교사는 소속 학교 신고만 바꿀 수 있다(단건 처리와 같다).
   */
  app.post("/api/staff/reports/bulk", async (req, res) => {
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const session = requireReportManager(req, res, school.id);
    if (!session) return;
    const body = req.body || {};
    const ids: string[] = Array.isArray(body.ids) ? [...new Set<string>(body.ids.filter((id: unknown): id is string => typeof id === "string"))] : [];
    if (ids.length === 0 || ids.length > 100) return safeError(res, 400, "처리할 신고를 1~100건 골라주세요.");
    const status: StoredReport["status"] | undefined = typeof body.status === "string" && body.status ? body.status : undefined;
    if (status !== undefined && !STATUS_VALUES.includes(status)) return safeError(res, 400, "처리 상태가 올바르지 않습니다.");
    const assignee = typeof body.assignee === "string" ? body.assignee.trim() : undefined;
    if (assignee !== undefined && assignee.length > 100) return safeError(res, 400, "담당자는 100자까지 적을 수 있습니다.");
    if (status === undefined && assignee === undefined) return safeError(res, 400, "바꿀 상태나 담당자를 골라주세요.");
    const actor = historyActor(session);
    let result: { changed: Array<{ report: StoredReport; statusFrom: string; assigned: boolean }>; skipped: string[]; all: StoredReport[] };
    try {
      result = await withReportsLock(async () => {
        const all = loadAllReports();
        const now = new Date().toISOString();
        const changed: Array<{ report: StoredReport; statusFrom: string; assigned: boolean }> = [];
        const skipped: string[] = [];
        for (const id of ids) {
          const report = all.find((item) => item.id === id && item.schoolId === school.id && !item.deletedAt);
          if (!report || report.moderationStatus === "held") { skipped.push(id); continue; }
          const statusFrom = report.status;
          const before = report.history?.length ?? 0;
          if (status !== undefined) applyStatus(report, status, actor, now);
          const assigned = assignee !== undefined && applyAssignee(report, assignee, actor, now);
          if ((report.history?.length ?? 0) !== before) report.updatedAt = now;
          changed.push({ report, statusFrom, assigned });
        }
        if (changed.length) await saveReports(all);
        return { changed, skipped, all };
      });
    } catch (err) {
      return safeError(res, 500, "여러 신고를 저장하지 못했습니다.", err);
    }
    reportsChanged();
    for (const { report, statusFrom } of result.changed) {
      const change = { status: { from: statusFrom, to: report.status } };
      notifyReporter(report, change);
      notifyMergedReporters(report, result.all, change);
      if (statusFrom !== "completed" && report.status === "completed") notifyMeTooDevices(report);
    }
    // 담당자 알림은 신고마다 따로 보내지 않고 한 번만 보낸다(같은 사람에게 여러 건이면 첫 신고로 연다).
    const assignedReports = result.changed.filter((item) => item.assigned).map((item) => item.report);
    if (assignedReports.length) notifyAssignee(assignedReports[0], session, assignedReports.length - 1);
    const what = [status ? `상태 ${STATUS_LABEL_KO[status] ?? status}` : null, assignee !== undefined ? `담당자 ${assignee || "비움"}` : null].filter(Boolean).join(" · ");
    audit(session, "report.bulk", `${result.changed.length}건`, `${school.schoolName} · ${what}`);
    return res.json({ ok: true, updated: result.changed.length, skipped: result.skipped });
  });

  /**
   * 중복 신고 합치기 — 같은 문제를 다시 신고한 것을 원래 신고에 합친다.
   * 중복 신고는 삭제와 같은 방식으로 목록에서 내려가고(관리자가 되살릴 수 있다), 그 신고에 공감한 기기는 원래 신고의 공감에 더한다.
   * 중복 신고를 한 학생은 "내 신고" 에서 원래 신고의 처리 상황을 이어서 본다. 신고를 내리는 일이라 개인 계정으로만 한다.
   */
  app.post("/api/staff/reports/:id/merge", async (req, res) => {
    const session = requireStaff(req, res);
    if (!session) return;
    if (!requirePersonalAccount(session, res)) return;
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const targetId = typeof req.body?.targetId === "string" ? req.body.targetId : "";
    if (!targetId || targetId === req.params.id) return safeError(res, 400, "합칠 원래 신고를 골라주세요.");
    let outcome: "ok" | "missing" | "target" | "private";
    try {
      outcome = await withReportsLock(async () => {
        const all = loadAllReports();
        const dup = all.find((item) => item.id === req.params.id && item.schoolId === school.id && !item.deletedAt);
        if (!dup) return "missing" as const;
        const target = all.find((item) => item.id === targetId && item.schoolId === school.id && !item.deletedAt && item.moderationStatus !== "held");
        if (!target) return "target" as const;
        // 합쳐진 신고를 한 학생은 원래 신고의 제목·처리 상황을 보게 된다. 학교만 보는 신고는 다른 학생에게 보이면 안 된다.
        if (target.visibility === "private") return "private" as const;
        const now = new Date().toISOString();
        const actor = historyActor(session);
        dup.deletedAt = now;
        dup.deletedBy = deletedByOf(session);
        dup.deleteReason = `${target.id}에 합침`;
        dup.mergedInto = target.id;
        dup.updatedAt = now;
        addHistory(dup, { ...actor, action: "merge", from: dup.id, to: target.id }, now);
        // 이 신고에 먼저 합쳐 둔 신고들도 원래 신고를 따라간다.
        const carried = all.filter((item) => item.mergedInto === dup.id);
        for (const item of carried) item.mergedInto = target.id;
        dup.mergedFrom = [];
        target.meTooHashes = [...new Set([...(target.meTooHashes ?? []), ...(dup.meTooHashes ?? [])])];
        target.mergedFrom = [...new Set([...(target.mergedFrom ?? []), dup.id, ...carried.map((item) => item.id)])];
        target.updatedAt = now;
        addHistory(target, { ...actor, action: "merge", from: dup.id, to: target.id }, now);
        await saveReports(all);
        return "ok" as const;
      });
    } catch (err) {
      return safeError(res, 500, "신고를 합치지 못했습니다.", err);
    }
    if (outcome === "missing") return safeError(res, 404, "해당 신고를 찾을 수 없습니다.");
    if (outcome === "target") return safeError(res, 404, "합칠 원래 신고를 찾을 수 없습니다. 공개된 신고에만 합칠 수 있습니다.");
    if (outcome === "private") return safeError(res, 400, "학교만 보는 신고에는 다른 신고를 합칠 수 없습니다. 합치면 다른 학생에게 그 신고가 보이게 됩니다.");
    reportsChanged();
    audit(session, "report.merge", req.params.id, `${school.schoolName} · ${targetId}에 합침`);
    return res.json({ ok: true });
  });

  /**
   * 학교만 보기로 바꾸기 — 공개된 신고에 민감한 내용이 있을 때 지우지 않고 공개 목록에서만 내린다.
   * 반대(공개로 바꾸기)는 신고한 학생의 뜻을 거스를 수 있어 두지 않는다.
   */
  app.post("/api/staff/reports/:id/make-private", async (req, res) => {
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const session = requireReportManager(req, res, school.id);
    if (!session) return;
    let outcome: { report: StoredReport; all: StoredReport[] } | "missing" | "already";
    try {
      outcome = await withReportsLock(async () => {
        const all = loadAllReports();
        const report = all.find((item) => item.id === req.params.id && item.schoolId === school.id && !item.deletedAt && (session.role !== "teacher" || item.moderationStatus !== "held"));
        if (!report) return "missing" as const;
        if (report.visibility === "private") return "already" as const;
        const now = new Date().toISOString();
        report.visibility = "private";
        report.updatedAt = now;
        addHistory(report, { ...historyActor(session), action: "visibility", from: "공개", to: "학교만 보기" }, now);
        await saveReports(all);
        return { report, all };
      });
    } catch (err) {
      return safeError(res, 500, "공개 범위를 바꾸지 못했습니다.", err);
    }
    if (outcome === "missing") return safeError(res, 404, "해당 신고를 찾을 수 없습니다.");
    if (outcome === "already") return safeError(res, 409, "이미 학교만 보는 신고입니다.");
    reportsChanged();
    audit(session, "report.private", req.params.id, school.schoolName);
    return res.json({ ok: true, data: toStaffReport(outcome.report, outcome.all, loadBlockedReporters()) });
  });

  /** 내부 메모 남기기 — 운영진·교사끼리만 본다. 교사는 공개 보류 신고를 볼 수 없으니 메모도 못 남긴다. */
  app.post("/api/staff/reports/:id/notes", async (req, res) => {
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const session = requireReportManager(req, res, school.id);
    if (!session) return;
    const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
    if (!text || text.length > MAX_STAFF_NOTE_LENGTH) return safeError(res, 400, `메모를 1~${MAX_STAFF_NOTE_LENGTH}자로 적어주세요.`);
    let outcome: { report: StoredReport; all: StoredReport[] } | "missing" | "full";
    try {
      outcome = await withReportsLock(async () => {
        const all = loadAllReports();
        const report = all.find((item) => item.id === req.params.id && item.schoolId === school.id && !item.deletedAt && (session.role !== "teacher" || item.moderationStatus !== "held"));
        if (!report) return "missing" as const;
        if ((report.staffNotes?.length ?? 0) >= MAX_STAFF_NOTES) return "full" as const;
        const note: StaffNote = {
          id: crypto.randomUUID(),
          at: new Date().toISOString(),
          text,
          actorName: session.name,
          actor: session.role === "teacher" ? "teacher" : "staff",
          accountId: session.accountId ?? null,
        };
        // 메모는 처리 내용이 아니라서 updatedAt 을 바꾸지 않는다(학생 화면의 새 소식·AI 요약 캐시에 영향 없게).
        report.staffNotes = [...(report.staffNotes ?? []), note];
        await saveReports(all);
        return { report, all };
      });
    } catch (err) {
      return safeError(res, 500, "메모를 저장하지 못했습니다.", err);
    }
    if (outcome === "missing") return safeError(res, 404, "해당 신고를 찾을 수 없습니다.");
    if (outcome === "full") return safeError(res, 400, `메모는 신고 하나에 ${MAX_STAFF_NOTES}개까지 남길 수 있습니다.`);
    return res.status(201).json({ ok: true, data: toStaffReport(outcome.report, outcome.all, loadBlockedReporters()) });
  });

  /** 내부 메모 지우기 — 남긴 본인(개인 계정)이나 관리자만. 공용 계정이 남긴 메모는 관리자만 지운다. */
  app.delete("/api/staff/reports/:id/notes/:noteId", async (req, res) => {
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const session = requireReportManager(req, res, school.id);
    if (!session) return;
    let outcome: { report: StoredReport; all: StoredReport[] } | "missing" | "forbidden";
    try {
      outcome = await withReportsLock(async () => {
        const all = loadAllReports();
        const report = all.find((item) => item.id === req.params.id && item.schoolId === school.id && !item.deletedAt);
        const note = report?.staffNotes?.find((item) => item.id === req.params.noteId);
        if (!report || !note) return "missing" as const;
        const own = Boolean(session.accountId) && note.accountId === session.accountId;
        if (!own && !isAdminRole(session.role)) return "forbidden" as const;
        report.staffNotes = (report.staffNotes ?? []).filter((item) => item.id !== note.id);
        await saveReports(all);
        return { report, all };
      });
    } catch (err) {
      return safeError(res, 500, "메모를 지우지 못했습니다.", err);
    }
    if (outcome === "missing") return safeError(res, 404, "메모를 찾을 수 없습니다.");
    if (outcome === "forbidden") return safeError(res, 403, "내가 남긴 메모만 지울 수 있습니다. (관리자는 모두 지울 수 있음)");
    return res.json({ ok: true, data: toStaffReport(outcome.report, outcome.all, loadBlockedReporters()) });
  });

  /** 자주 쓰는 문구 — 운영진·교사가 처리 메모와 학생 답변에 넣어 쓴다. */
  app.get("/api/staff/reply-templates", (req, res) => {
    const session = sessionOf(req);
    if (!session) return safeError(res, 401, "운영진 또는 교사 로그인이 필요합니다.");
    return res.json({ ok: true, data: loadReplyTemplates(), canEdit: session.role !== "teacher" });
  });

  /** 자주 쓰는 문구 저장 (운영진). 목록 전체를 받아 바꾼다. */
  app.put("/api/staff/reply-templates", async (req, res) => {
    const session = requireStaff(req, res);
    if (!session) return;
    const list: unknown[] | null = Array.isArray(req.body?.templates) ? req.body.templates : null;
    if (!list || list.length > MAX_REPLY_TEMPLATES) return safeError(res, 400, `문구는 ${MAX_REPLY_TEMPLATES}개까지 저장할 수 있습니다.`);
    const clean: ReplyTemplate[] = [];
    for (const raw of list) {
      const item = (raw ?? {}) as Partial<ReplyTemplate>;
      const kind = item.kind === "note" || item.kind === "reply" ? item.kind : null;
      const text = typeof item.text === "string" ? item.text.trim() : "";
      if (!kind || !text) continue;
      if (text.length > 300) return safeError(res, 400, "문구는 300자까지 적을 수 있습니다.");
      const id = typeof item.id === "string" && /^[a-z0-9-]{1,40}$/i.test(item.id) && !clean.some((other) => other.id === item.id) ? item.id : crypto.randomUUID();
      clean.push({ id, kind, text });
    }
    try {
      await withDocLock("settings", () => saveNotificationSettings({ ...loadNotificationSettings(), replyTemplates: clean }));
    } catch (err) {
      return safeError(res, 500, STORE_SCHEMA_HINT, err);
    }
    audit(session, "settings.templates", null, `${clean.length}개`);
    return res.json({ ok: true, data: clean });
  });

  /**
   * 담당자 칸 자동완성 — 이 학교를 맡을 수 있는 개인 계정 이름(켜진 계정)과 이 학교 신고에 적었던 담당자.
   * 계정 이름으로 지정하면 그 사람이 담당 알림을 받는다. 아이디·역할 같은 계정 정보는 내보내지 않는다.
   */
  app.get("/api/staff/assignee-names", (req, res) => {
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    if (!requireReportManager(req, res, school.id)) return;
    const accounts = loadStaffAccounts()
      .filter((account) => !account.disabled && (account.role !== "teacher" || account.schoolId === school.id))
      .map((account) => account.displayName.trim())
      .filter(Boolean);
    const used = new Map<string, number>();
    for (const report of loadReports()) {
      const name = report.schoolId === school.id ? report.assignee?.trim() : "";
      if (name) used.set(name, (used.get(name) ?? 0) + 1);
    }
    const accountSet = new Set(accounts);
    const others = [...used.entries()].filter(([name]) => !accountSet.has(name)).sort((a, b) => b[1] - a[1]).slice(0, 30).map(([name]) => name);
    return res.json({ ok: true, accounts: [...accountSet].sort((a, b) => a.localeCompare(b, "ko")), used: others });
  });

  /**
   * 고친 뒤 사진 올리기 — 운영진·교사. 학생 화면에 고치기 전 사진과 나란히 보인다(공개).
   * 사람이 찍히지 않게 올려 달라고 화면에서 안내한다. 공개 보류 신고에는 올릴 수 없다.
   */
  app.post("/api/staff/reports/:id/resolution-photos", async (req, res) => {
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const session = requireReportManager(req, res, school.id);
    if (!session) return;
    const parsed = parseIncomingPhotos({ photos: req.body?.photos });
    if (!parsed.ok) return safeError(res, 400, parsed.error);
    if (parsed.photos.length === 0) return safeError(res, 400, "올릴 사진을 골라주세요.");
    const current = loadAllReports().find((item) => item.id === req.params.id && item.schoolId === school.id && !item.deletedAt);
    if (!current) return safeError(res, 404, "해당 신고를 찾을 수 없습니다.");
    if (current.moderationStatus === "held") return safeError(res, 409, "먼저 안전성 검토에서 신고를 승인해주세요.");
    if ((current.resolutionPhotos?.length ?? 0) + parsed.photos.length > MAX_RESOLUTION_PHOTOS) return safeError(res, 400, `고친 뒤 사진은 ${MAX_RESOLUTION_PHOTOS}장까지 올릴 수 있습니다.`);
    let stored: StoredPhoto[];
    try {
      stored = await uploadPhotos(parsed.photos);
    } catch (err) {
      return safeError(res, 502, "사진을 저장하지 못했습니다. 잠시 후 다시 시도해주세요.", err);
    }
    let outcome: { report: StoredReport; all: StoredReport[] } | "missing" | "full";
    try {
      outcome = await withReportsLock(async () => {
        const all = loadAllReports();
        const report = all.find((item) => item.id === req.params.id && item.schoolId === school.id && !item.deletedAt && item.moderationStatus !== "held");
        if (!report) return "missing" as const;
        if ((report.resolutionPhotos?.length ?? 0) + stored.length > MAX_RESOLUTION_PHOTOS) return "full" as const;
        const now = new Date().toISOString();
        report.resolutionPhotos = [...(report.resolutionPhotos ?? []), ...stored];
        report.updatedAt = now;
        addHistory(report, { ...historyActor(session), action: "photo", to: `고친 뒤 사진 ${stored.length}장 올림` }, now);
        await saveReports(all);
        return { report, all };
      });
    } catch (err) {
      await removePhotos(stored);
      return safeError(res, 500, "사진을 저장하지 못했습니다.", err);
    }
    if (outcome === "missing" || outcome === "full") {
      await removePhotos(stored);
      return outcome === "missing" ? safeError(res, 404, "해당 신고를 찾을 수 없습니다.") : safeError(res, 400, `고친 뒤 사진은 ${MAX_RESOLUTION_PHOTOS}장까지 올릴 수 있습니다.`);
    }
    return res.status(201).json({ ok: true, data: toStaffReport(outcome.report, outcome.all, loadBlockedReporters()) });
  });

  /** 고친 뒤 사진 지우기 — 사진 저장소에서도 바로 지운다(학생 사진과 달리 되살릴 일이 없다). */
  app.delete("/api/staff/reports/:id/resolution-photos/:month/:file", async (req, res) => {
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const session = requireReportManager(req, res, school.id);
    if (!session) return;
    const photoId = `${req.params.month}/${req.params.file}`;
    if (!PHOTO_ID_PATTERN.test(photoId)) return safeError(res, 404, "사진을 찾을 수 없습니다.");
    let removed: StoredPhoto | null = null;
    let outcome: { report: StoredReport; all: StoredReport[] } | null = null;
    try {
      outcome = await withReportsLock(async () => {
        const all = loadAllReports();
        const report = all.find((item) => item.id === req.params.id && item.schoolId === school.id && !item.deletedAt);
        removed = report?.resolutionPhotos?.find((photo) => photo.id === photoId) ?? null;
        if (!report || !removed) return null;
        const now = new Date().toISOString();
        report.resolutionPhotos = (report.resolutionPhotos ?? []).filter((photo) => photo.id !== photoId);
        report.updatedAt = now;
        addHistory(report, { ...historyActor(session), action: "photo", to: "고친 뒤 사진 1장 지움" }, now);
        await saveReports(all);
        return { report, all };
      });
    } catch (err) {
      return safeError(res, 500, "사진을 지우지 못했습니다.", err);
    }
    const photo = removed as StoredPhoto | null;
    if (!outcome || !photo) return safeError(res, 404, "사진을 찾을 수 없습니다.");
    await removePhotos([photo]);
    return res.json({ ok: true, data: toStaffReport(outcome.report, outcome.all, loadBlockedReporters()) });
  });
}
