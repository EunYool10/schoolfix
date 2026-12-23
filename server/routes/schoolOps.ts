/**
 * 알려진 문제 안내 · 정기 점검 라우트 — server.ts 에서 옮겼다.
 * 둘 다 설정 문서에 함께 저장한다(Supabase 스키마를 바꾸지 않게).
 */

import crypto from "crypto";
import { FIELD_LIMITS, safeError } from "../api/serverSecurity";
import { maskProfanity } from "../../src/security/profanityFilter";
import { ISSUE_CATEGORIES } from "../../src/types";
import { kstToday } from "../../src/utils/plannedDate";
import { NOTICE_LIMITS, noticeActive, noticeInputError, pruneNotices, type SchoolNotice } from "../../src/utils/notices";
import { appendInspectionLog, INSPECTION_LIMITS, inspectionInputError, inspectionState, type InspectionItem } from "../../src/utils/inspections";
import type { SchoolCatalogEntry, StoredReport } from "../types";
import { schoolLocationTypes, type RouteContext } from "./context";

/** 학생 화면용 알려진 문제 안내 — 지금 걸려 있는 것만. 올린 사람 이름은 내보내지 않는다. */
function publicNotice(notice: SchoolNotice) {
  return { id: notice.id, locationType: notice.locationType, place: notice.place, text: notice.text, until: notice.until, createdAt: notice.createdAt };
}

// ---------------------------------------------------------------------------
// 정기 점검 목록 (inspections.ts) — 운영진·교사. 설정 문서에 함께 저장한다(Supabase 스키마를 바꾸지 않게).
// ---------------------------------------------------------------------------

function withInspectionState(item: InspectionItem) {
  return { ...item, ...inspectionState(item) };
}

/** 점검 항목 입력 — 맞으면 값, 틀리면 오류 문구 */
function readInspectionInput(body: Record<string, unknown>, school: SchoolCatalogEntry): { name: string; locationType: string | null; place: string | null; cycleDays: number } | string {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const place = typeof body.place === "string" ? body.place.trim() : "";
  const cycleDays = Number(body.cycleDays);
  const locationType = typeof body.locationType === "string" && body.locationType.trim() ? body.locationType.trim() : null;
  if (locationType !== null && !schoolLocationTypes(school).has(locationType)) return "학교 장소 목록에 있는 장소를 골라주세요.";
  const problem = inspectionInputError({ name, place, cycleDays });
  if (problem) return problem;
  return { name, locationType, place: place || null, cycleDays };
}

export function registerSchoolOpsRoutes(ctx: RouteContext) {
  const { app, findSchool, requireReportManager, historyActor, loadSettings, saveSettings, withSettingsLock, loadNotices, loadInspections, storeSchemaHint, audit, withReportsLock, loadAllReports, saveReports, nextReportId, reportsChanged } = ctx;

  app.get("/api/schools/:schoolId/notices", (req, res) => {
    const school = findSchool(req.params.schoolId);
    if (!school) return safeError(res, 404, "지원 중인 학교를 찾을 수 없습니다.");
    const today = kstToday();
    return res.json({ ok: true, data: loadNotices().filter((notice) => notice.schoolId === school.id && noticeActive(notice, today)).map(publicNotice) });
  });

  /** 운영진·교사 화면 — 끝난 안내도 (한동안) 함께 보여 준다. */
  app.get("/api/staff/notices", (req, res) => {
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    if (!requireReportManager(req, res, school.id)) return;
    const today = kstToday();
    const list = loadNotices().filter((notice) => notice.schoolId === school.id);
    return res.json({ ok: true, today, data: list.map((notice) => ({ ...notice, active: noticeActive(notice, today) })) });
  });

  app.post("/api/staff/notices", async (req, res) => {
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const session = requireReportManager(req, res, school.id);
    if (!session) return;
    const body = req.body || {};
    const text = typeof body.text === "string" ? body.text.trim() : "";
    const place = typeof body.place === "string" ? body.place.trim() : "";
    const until = typeof body.until === "string" && body.until.trim() ? body.until.trim() : null;
    const types = new Set((school.locationTypes ?? []).map((entry) => entry.type).concat(school.locations.map((location) => location.type)));
    const locationType = typeof body.locationType === "string" && body.locationType.trim() ? body.locationType.trim() : null;
    if (locationType !== null && !types.has(locationType)) return safeError(res, 400, "학교 장소 목록에 있는 장소를 골라주세요.");
    const problem = noticeInputError({ text, place, until });
    if (problem) return safeError(res, 400, problem);
    const today = kstToday();
    const notice: SchoolNotice = {
      id: `NTC-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
      schoolId: school.id,
      locationType,
      place: place || null,
      text,
      until,
      createdAt: new Date().toISOString(),
      createdBy: session.name,
    };
    let full = false;
    try {
      await withSettingsLock(async () => {
        const list = pruneNotices(loadNotices(), today);
        if (list.filter((item) => item.schoolId === school.id && noticeActive(item, today)).length >= NOTICE_LIMITS.perSchool) {
          full = true;
          return;
        }
        await saveSettings({ ...loadSettings(), notices: [notice, ...list] });
      });
    } catch (err) {
      return safeError(res, 500, storeSchemaHint, err);
    }
    if (full) return safeError(res, 400, `안내는 학교마다 ${NOTICE_LIMITS.perSchool}개까지 걸어 둘 수 있습니다. 끝난 안내를 먼저 내려주세요.`);
    audit(session, "notice.create", notice.id, `${school.schoolName} · ${[locationType ?? "학교 전체", place].filter(Boolean).join(" ")} · ${text.slice(0, 60)}`);
    return res.status(201).json({ ok: true, data: { ...notice, active: true } });
  });

  app.delete("/api/staff/notices/:id", async (req, res) => {
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const session = requireReportManager(req, res, school.id);
    if (!session) return;
    let removed: SchoolNotice | null = null;
    try {
      await withSettingsLock(async () => {
        const list = loadNotices();
        removed = list.find((notice) => notice.id === req.params.id && notice.schoolId === school.id) ?? null;
        if (!removed) return;
        await saveSettings({ ...loadSettings(), notices: list.filter((notice) => notice !== removed) });
      });
    } catch (err) {
      return safeError(res, 500, storeSchemaHint, err);
    }
    const gone = removed as SchoolNotice | null;
    if (!gone) return safeError(res, 404, "안내를 찾을 수 없습니다.");
    audit(session, "notice.delete", gone.id, `${school.schoolName} · ${gone.text.slice(0, 60)}`);
    return res.json({ ok: true });
  });

  app.get("/api/staff/inspections", (req, res) => {
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    if (!requireReportManager(req, res, school.id)) return;
    return res.json({ ok: true, today: kstToday(), data: loadInspections().filter((item) => item.schoolId === school.id).map(withInspectionState) });
  });

  app.post("/api/staff/inspections", async (req, res) => {
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const session = requireReportManager(req, res, school.id);
    if (!session) return;
    const input = readInspectionInput(req.body || {}, school);
    if (typeof input === "string") return safeError(res, 400, input);
    const item: InspectionItem = { id: `INS-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`, schoolId: school.id, ...input, createdAt: new Date().toISOString(), createdBy: session.name, logs: [] };
    let full = false;
    try {
      await withSettingsLock(async () => {
        const list = loadInspections();
        if (list.filter((entry) => entry.schoolId === school.id).length >= INSPECTION_LIMITS.perSchool) { full = true; return; }
        await saveSettings({ ...loadSettings(), inspections: [...list, item] });
      });
    } catch (err) {
      return safeError(res, 500, storeSchemaHint, err);
    }
    if (full) return safeError(res, 400, `점검 항목은 학교마다 ${INSPECTION_LIMITS.perSchool}개까지 만들 수 있습니다.`);
    audit(session, "inspection.create", item.id, `${school.schoolName} · ${item.name}`);
    return res.status(201).json({ ok: true, data: withInspectionState(item) });
  });

  app.patch("/api/staff/inspections/:id", async (req, res) => {
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const session = requireReportManager(req, res, school.id);
    if (!session) return;
    const input = readInspectionInput(req.body || {}, school);
    if (typeof input === "string") return safeError(res, 400, input);
    let updated: InspectionItem | null = null;
    try {
      await withSettingsLock(async () => {
        const list = loadInspections();
        const index = list.findIndex((entry) => entry.id === req.params.id && entry.schoolId === school.id);
        if (index < 0) return;
        updated = { ...list[index], ...input };
        list[index] = updated;
        await saveSettings({ ...loadSettings(), inspections: list });
      });
    } catch (err) {
      return safeError(res, 500, storeSchemaHint, err);
    }
    const saved = updated as InspectionItem | null;
    if (!saved) return safeError(res, 404, "점검 항목을 찾을 수 없습니다.");
    audit(session, "inspection.update", saved.id, `${school.schoolName} · ${saved.name}`);
    return res.json({ ok: true, data: withInspectionState(saved) });
  });

  app.delete("/api/staff/inspections/:id", async (req, res) => {
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const session = requireReportManager(req, res, school.id);
    if (!session) return;
    let removed: InspectionItem | null = null;
    try {
      await withSettingsLock(async () => {
        const list = loadInspections();
        removed = list.find((entry) => entry.id === req.params.id && entry.schoolId === school.id) ?? null;
        if (!removed) return;
        await saveSettings({ ...loadSettings(), inspections: list.filter((entry) => entry !== removed) });
      });
    } catch (err) {
      return safeError(res, 500, storeSchemaHint, err);
    }
    const gone = removed as InspectionItem | null;
    if (!gone) return safeError(res, 404, "점검 항목을 찾을 수 없습니다.");
    audit(session, "inspection.delete", gone.id, `${school.schoolName} · ${gone.name}`);
    return res.json({ ok: true });
  });

  /**
   * 점검 결과 남기기. 문제가 있으면 그 자리에서 신고로 등록할 수 있다(report: { category, title, private }).
   * 등록한 신고는 학생 신고와 같은 목록에 "확인 중" 으로 들어가고, 처리 이력에 어느 점검에서 왔는지 남는다.
   */
  app.post("/api/staff/inspections/:id/check", async (req, res) => {
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const session = requireReportManager(req, res, school.id);
    if (!session) return;
    const body = req.body || {};
    const result = body.result === "ok" || body.result === "issue" ? body.result : null;
    if (!result) return safeError(res, 400, "점검 결과를 골라주세요.");
    const note = typeof body.note === "string" ? body.note.trim() : "";
    if (note.length > INSPECTION_LIMITS.note) return safeError(res, 400, `메모는 ${INSPECTION_LIMITS.note}자까지 적을 수 있습니다.`);
    const reportInput = result === "issue" && body.report && typeof body.report === "object" ? body.report as Record<string, unknown> : null;
    const category = typeof reportInput?.category === "string" ? reportInput.category : "";
    const title = typeof reportInput?.title === "string" ? reportInput.title.trim() : "";
    if (reportInput) {
      if (!(ISSUE_CATEGORIES as readonly string[]).includes(category)) return safeError(res, 400, "문제 종류를 골라주세요.");
      if (title.length < 2 || title.length > FIELD_LIMITS.title.max) return safeError(res, 400, `신고 제목을 2~${FIELD_LIMITS.title.max}자로 적어주세요.`);
      if (note.length < 5) return safeError(res, 400, "신고로 등록하려면 무엇이 문제인지 5자 이상 적어주세요.");
    }
    const item = loadInspections().find((entry) => entry.id === req.params.id && entry.schoolId === school.id);
    if (!item) return safeError(res, 404, "점검 항목을 찾을 수 없습니다.");

    const now = new Date();
    let reportId: string | null = null;
    if (reportInput) {
      const actor = historyActor(session);
      const report: StoredReport = {
        id: "",
        schoolId: school.id,
        schoolName: school.schoolName,
        locationId: null,
        locationType: item.locationType ?? "기타",
        title: maskProfanity(title).text,
        location: item.locationType ?? "기타",
        locationDetail: item.place ?? item.name,
        category,
        description: maskProfanity(note).text,
        photos: [],
        status: "reviewing",
        reviewedAt: now.toISOString(),
        moderationStatus: "approved",
        moderationReason: null,
        riskAnalysis: null,
        riskAnalysisError: null,
        ownerTokenHash: null,
        reporterHash: null,
        source: "inspection",
        ...(reportInput.private === true ? { visibility: "private" as const } : {}),
        deletedAt: null,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
        history: [{ at: now.toISOString(), ...actor, action: "inspection", to: `정기 점검 "${item.name}"에서 등록` }],
      };
      try {
        await withReportsLock(async () => {
          const latest = loadAllReports();
          report.id = nextReportId(latest, now);
          latest.unshift(report);
          await saveReports(latest);
        });
      } catch (err) {
        return safeError(res, 500, "신고를 등록하지 못했습니다.", err);
      }
      reportId = report.id;
      reportsChanged();
    }

    let saved: InspectionItem | null = null;
    try {
      await withSettingsLock(async () => {
        const list = loadInspections();
        const index = list.findIndex((entry) => entry.id === item.id);
        if (index < 0) return;
        saved = { ...list[index], logs: appendInspectionLog(list[index].logs ?? [], { at: now.toISOString(), by: session.name, result, note: note || null, reportId }) };
        list[index] = saved;
        await saveSettings({ ...loadSettings(), inspections: list });
      });
    } catch (err) {
      return safeError(res, 500, reportId ? `${reportId} 신고는 등록했지만 점검 기록을 저장하지 못했습니다.` : storeSchemaHint, err);
    }
    const done = saved as InspectionItem | null;
    if (!done) return safeError(res, 404, "점검 항목을 찾을 수 없습니다.");
    return res.json({ ok: true, data: withInspectionState(done), reportId });
  });
}
