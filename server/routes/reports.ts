/**
 * 누구나 쓰는 신고 API (학생 로그인 없음)
 *
 * 학교 목록, 신고 목록·상세·위치별 통계, 사진, 신고 접수와 사진으로 초안 쓰기, 내 신고와 확인 코드로 다시 연결,
 * 나도 겪었어요·고쳐졌는지 확인·만족도·추가 설명, 학교 추가 신청, 전체 학교 현황판.
 */

import crypto from "crypto";
import { PHOTO_ID_PATTERN, photoTypeFromId, type StoredPhoto, decodePhotoDataUrl } from "../api/photoStore";
import { safeError, rateLimit, ownerTokenHashes, LIMITS, normalizeRecoveryCode, hashRecoveryCode, issueOwnerToken, safeHashEqual, FIELD_LIMITS, validateReportInput, issueRecoveryCode } from "../api/serverSecurity";
import { facilityPhotoSchool } from "./facility";
import type { SchoolApplication, StoredReport, ReportFollowup } from "../types";
import { sendApplicationNotification, sendText } from "../api/notify";
import { maskProfanity, maskTerms } from "../../src/security/profanityFilter";
import { computeStatistics, photosAsAttachments } from "../reportViews";
import { type BoardItem, summarizeSchools } from "../../src/utils/statusBoard";
import { parseFilterQuery, filterReports } from "../../src/utils/reportFilter";
import { ISSUE_CATEGORIES } from "../../src/types";
import { RISK_LEVELS } from "../api/riskAnalysis";
import { STATUS_VALUES, ownsReport, addHistory } from "../reportRules";
import { type LocationStatInput, aggregateLocationStats, normalizeLocationText } from "../api/locationStats";
import { castVote, verificationCounts, shouldReopen } from "../api/reportVerify";
import { feedbackPending } from "../../src/utils/feedback";
import { type ClarifySession, getClarifySession, MAX_CLARIFY_QUESTIONS, composeDescription, analyzeClarity, createClarifySession, dropClarifySession } from "../api/reportClarify";
import { parseNoiseMeasurement } from "../../src/utils/noise";
import { isDetailOptional } from "../../src/data/locationRules";
import { evaluateReporter } from "../api/abuseGuard";
import { draftFromPhoto } from "../api/photoDraft";
import type { RouteContext } from "./context";

/** 신고 하나에 덧붙일 수 있는 설명 수와 설명 하나의 사진 수 */
const MAX_FOLLOWUPS = 10;
const MAX_FOLLOWUP_PHOTOS = 3;

/** 확인 코드로 연결할 수 있는 기기 수. 넘으면 가장 오래된 연결부터 끊는다. */
const MAX_EXTRA_OWNERS = 10;

export function registerReportRoutes(ctx: RouteContext) {
  const {
    app, loadSchools, findSchool, withDocLock, readRawReports, loadAllReports, loadPublicReports,
    loadSchoolApplications, loadSettings: loadNotificationSettings, loadBlockedReporters, notifyReporter,
    deviceHash, saveSchoolApplications, moderateReport, withReportsLock, saveReports, photoBackend,
    photoCache, ensurePhotoBackend, parseIncomingPhotos, uploadPhotos, removePhotos, buildRepeatContext,
    runRiskAnalysis, publicBaseUrl, notifyNewReport, nextReportId, sessionOf, reportsChanged,
    toPublicReport, toMyReport, toMergedMyReport,
  } = ctx;

  /**
   * 신고 사진. 공개된 신고의 사진은 누구나, 공개 보류 신고의 사진은 운영진만 볼 수 있다.
   * 삭제된 신고의 사진이나 어느 신고에도 속하지 않은 id 는 없는 것으로 답한다.
   */
  app.get("/api/photos/:month/:file", async (req, res) => {
    const id = `${req.params.month}/${req.params.file}`;
    if (!PHOTO_ID_PATTERN.test(id)) return safeError(res, 404, "사진을 찾을 수 없습니다.");
    // 사진마다 전체 목록을 복제하지 않도록 저장소 원본을 읽기만 한다.
    const raw = readRawReports();
    // 고친 뒤 사진도 신고 사진처럼 공개한다(운영진·교사가 올린 사진).
    let report = raw.find((r) => r.photos?.some((photo) => photo.id === id) || r.resolutionPhotos?.some((photo) => photo.id === id));
    let isPublic = Boolean(report) && report?.moderationStatus !== "held";
    const viewer = sessionOf(req);
    // 공개 보류 신고의 사진은 운영진만 본다.
    let canSeePrivate = Boolean(viewer && viewer.role !== "teacher");
    if (!report) {
      // 학생이 나중에 덧붙인 설명의 사진은 공개하지 않는다. 그 학교를 맡은 운영진·교사만 본다.
      report = raw.find((r) => r.followups?.some((followup) => followup.photos?.some((photo) => photo.id === id)));
      isPublic = false;
      canSeePrivate = Boolean(viewer && report && (viewer.role !== "teacher" || viewer.schoolId === report.schoolId));
    }
    // 학교 지도 도면과 수리 전·후 사진은 공개하지 않는다. 그 학교를 맡은 운영진·교사만 본다.
    const facilitySchool = report ? null : facilityPhotoSchool(loadNotificationSettings(), id);
    if (facilitySchool) {
      if (!viewer || (viewer.role === "teacher" && viewer.schoolId !== facilitySchool)) return safeError(res, 404, "사진을 찾을 수 없습니다.");
    } else {
      if (!report || report.deletedAt) return safeError(res, 404, "사진을 찾을 수 없습니다.");
      if (!isPublic && !canSeePrivate) return safeError(res, 404, "사진을 찾을 수 없습니다.");
    }

    try {
      let buffer = photoCache.get(id);
      if (!buffer) {
        if (!(await ensurePhotoBackend())) return safeError(res, 503, "사진을 불러오지 못했습니다.");
        buffer = (await photoBackend.get(id)) ?? undefined;
        if (!buffer) return safeError(res, 404, "사진을 찾을 수 없습니다.");
        photoCache.set(id, buffer);
      }
      res.setHeader("Content-Type", photoTypeFromId(id));
      // 신고가 나중에 삭제·보류될 수 있으므로 공용 캐시에는 두지 않고 브라우저에서만 잠깐 둔다.
      // 학교만 보는 신고의 사진 주소(추측할 수 없는 무작위 값)는 신고한 학생("내 신고")과 운영진·교사에게만 전달된다.
      // 그 학생이 로그인 없이 자기 사진을 볼 수 있게 주소로 열어 주되, 브라우저에도 남기지 않는다.
      res.setHeader("Cache-Control", report && isPublic && report.visibility !== "private" ? "private, max-age=3600" : "private, no-store");
      res.setHeader("Content-Disposition", "inline");
      return res.send(buffer);
    } catch (err) {
      return safeError(res, 502, "사진을 불러오지 못했습니다.", err);
    }
  });

  app.get("/api/schools", (_req, res) => {
    return res.json({ ok: true, data: loadSchools().map(({ id, schoolName, officialWebsite, address, highSchoolType, supportStatus, verificationStatus, verifiedAt, sourceUrl, departments }) => ({ id, schoolName, officialWebsite, address, highSchoolType, supportStatus, verificationStatus, verifiedAt, sourceUrl, departments })) });
  });

  app.get("/api/schools/:schoolId/locations", (req, res) => {
    const school = findSchool(req.params.schoolId);
    if (!school) return safeError(res, 404, "지원 중인 학교를 찾을 수 없습니다.");
    return res.json({ ok: true, schoolId: school.id, data: school.locations.filter((location) => location.verificationStatus !== "user_entered"), locationTypes: school.locationTypes ?? [...new Set(school.locations.map((location) => location.type))].map((type) => ({ type, verificationStatus: "official" })), verificationStatus: school.verificationStatus, sourceUrl: school.sourceUrl });
  });

  /** 학교 추가 요청은 학생 화면에 공개하지 않고 DATA_DIR에 별도 보관한다. */
  app.post("/api/school-applications", rateLimit("schoolApplication", { windowMs: 60 * 60 * 1000, max: 5, message: "신청이 너무 많습니다. 잠시 후 다시 시도해주세요." }), async (req, res) => {
    const body = req.body || {};
    const schoolName = typeof body.schoolName === "string" ? body.schoolName.trim() : "";
    const website = typeof body.website === "string" ? body.website.trim() : "";
    const address = typeof body.address === "string" ? body.address.trim() : "";
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    const requests = typeof body.requests === "string" ? body.requests.trim() : "";
    const replyEmail = typeof body.replyEmail === "string" ? body.replyEmail.trim() : "";
    if (!schoolName || schoolName.length > 100 || !address || address.length > 200 || !reason || reason.length > 1000 || requests.length > 1000 || replyEmail.length > 254) {
      return safeError(res, 400, "필수 항목을 확인하고 입력 길이를 줄여주세요.");
    }
    try {
      const parsedUrl = new URL(website);
      if (!(parsedUrl.protocol === "https:" || parsedUrl.protocol === "http:") || website.length > 500) throw new Error("invalid website");
    } catch {
      return safeError(res, 400, "학교 공식 홈페이지 주소를 확인해주세요.");
    }
    if (replyEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyEmail)) return safeError(res, 400, "회신 이메일 주소를 확인해주세요.");

    const now = new Date().toISOString();
    const application: SchoolApplication = {
      id: `SCH-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
      schoolName, website, address, reason, requests, replyEmail,
      status: "new", createdAt: now, updatedAt: now,
    };
    try {
      await withDocLock("school_applications", () => saveSchoolApplications([application, ...loadSchoolApplications()]));
    } catch {
      return safeError(res, 500, "신청을 저장하지 못했습니다. 잠시 후 다시 시도해주세요.");
    }
    if (loadNotificationSettings().applications) {
      // 응답을 기다리지 않는다. 알림 실패가 신청 접수를 막지 않는다.
      void sendApplicationNotification({
        schoolName: maskProfanity(schoolName).text,
        address: maskProfanity(address).text,
        website,
        reason: maskProfanity(reason).text,
        hasReplyEmail: Boolean(replyEmail),
        link: publicBaseUrl(),
      });
    }
    return res.status(201).json({ ok: true, data: { id: application.id, createdAt: application.createdAt } });
  });

  /** 전체 신고 — 누구나 조회 가능. 개인정보 없음. */
  app.get("/api/reports", (req, res) => {
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const reports = loadPublicReports().filter((report) => report.schoolId === school.id);
    res.json({
      ok: true,
      data: reports.map(toPublicReport),
      stats: computeStatistics(reports),
    });
  });

  /** 전체 학교 현황판용 — 화면에 필요한 값만 골라 담는다(신고 내용·담당자·위험도·처리 메모는 내보내지 않는다). */
  function toBoardItem(r: StoredReport): BoardItem {
    const school = findSchool(r.schoolId);
    const photo = r.resolutionPhotos?.[0];
    return {
      id: r.id,
      schoolId: r.schoolId ?? "",
      schoolName: school?.schoolName ?? r.schoolName ?? "",
      title: maskProfanity(r.title ?? "").text,
      location: r.location,
      locationType: r.locationType ?? r.location,
      locationDetail: r.locationDetail ? maskProfanity(r.locationDetail).text : null,
      category: r.category,
      status: r.status,
      createdAt: r.createdAt,
      completedAt: r.completedAt ?? null,
      plannedDate: r.plannedDate ?? null,
      meTooCount: (r.meTooHashes?.length ?? 0) + (r.mergedFrom?.length ?? 0),
      resolutionPhotos: photo ? [{ url: `/api/photos/${photo.id}` }] : [],
    };
  }

  /**
   * 현황판 숫자와 목록 — 누구나. 지원하는 모든 학교를 한 번에 주고, ?schoolId= 를 붙이면 그 학교만 준다.
   * 공개 신고만 센다(학교만 보는 신고·공개 보류·삭제한 신고 제외).
   */
  app.get("/api/board", rateLimit("board", { windowMs: 10 * 60 * 1000, max: 300, message: "현황판을 너무 자주 불렀습니다. 잠시 후 다시 시도해주세요." }), (req, res) => {
    const only = req.query.schoolId === undefined ? null : findSchool(req.query.schoolId);
    if (only === undefined) return safeError(res, 404, "지원 중인 학교를 찾을 수 없습니다.");
    const schools = (only ? [only] : loadSchools()).map(({ id, schoolName }) => ({ id, name: schoolName }));
    const items = loadPublicReports().filter((report) => !only || report.schoolId === only.id).map(toBoardItem);
    res.setHeader("Cache-Control", "public, max-age=30");
    return res.json({ ok: true, data: summarizeSchools(items, schools) });
  });

  // ---------------------------------------------------------------------------
  // 위치별 통계
  //
  // "어느 장소에서 문제가 가장 많이 발생하는가" 를 실제 DB 에서 계산한다.
  // OpenAI 를 호출하지 않는다 — 통계는 결정론적이어야 하고 조회마다 비용이 들면 안 된다.
  //
  // 목록 화면과 **같은 필터 규칙**(src/utils/reportFilter.ts)을 쓴다.
  // 규칙이 두 벌이면 "최근 7일" 로 좁힌 목록과 그 아래 통계가 서로 다른 신고를 세게 된다.
  // ---------------------------------------------------------------------------

  app.get("/api/reports/location-statistics", (req, res) => {
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const filters = parseFilterQuery(
      req.query as Record<string, unknown>,
      ISSUE_CATEGORIES,
      RISK_LEVELS,
      STATUS_VALUES
    );

    // 공개 DTO 로 바꾼 뒤 거른다. 목록 화면이 받는 것과 정확히 같은 데이터를 세게 된다.
    const scoped = filterReports(loadPublicReports().filter((report) => report.schoolId === school.id).map(toPublicReport), filters);

    const input: LocationStatInput[] = scoped.map((r) => ({
      location: r.location,
      locationDetail: [r.locationDetail, r.buildingName, r.floor, r.department, r.grade ? `${r.grade}학년` : null, r.className, r.roomName].filter(Boolean).join(" · ") || null,
      category: r.category,
      riskLevel: r.riskLevel,
      createdAt: r.createdAt,
    }));

    res.json({
      ok: true,
      total: scoped.length,
      locations: aggregateLocationStats(input),
      appliedFilters: filters,
    });
  });

  /** 신고 상세 — 목록과 동일한 공개 범위 (§56) */
  app.get("/api/reports/:id", (req, res) => {
    const school = findSchool(req.query.schoolId);
    const report = school ? loadPublicReports().find((r) => r.id === req.params.id && r.schoolId === school.id) : undefined;
    if (!report) {
      return safeError(res, 404, "해당 신고를 찾을 수 없습니다.");
    }
    return res.json({ ok: true, data: toPublicReport(report) });
  });

  /**
   * 내 신고 — 브라우저가 보관한 익명 소유 토큰으로 조회한다.
   * 토큰을 URL 에 노출하지 않기 위해 POST 를 쓴다.
   */
  app.post("/api/reports/mine", (req, res) => {
    const school = findSchool(req.body?.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const hashes = ownerTokenHashes(req.body?.tokens);
    if (hashes.size === 0) {
      return res.json({ ok: true, data: [] });
    }

    const all = loadAllReports();
    const mine = all.filter((r) => !r.deletedAt && r.schoolId === school.id && ownsReport(r, hashes));
    // 운영진이 다른 신고에 합친 내 신고는 원래 신고의 처리 상황을 이어서 보여 준다.
    const merged = all
      .filter((r) => r.deletedAt && r.mergedInto && r.schoolId === school.id && ownsReport(r, hashes))
      .flatMap((r) => {
        const target = all.find((item) => item.id === r.mergedInto && !item.deletedAt);
        return target ? [toMergedMyReport(r, target)] : [];
      });
    return res.json({ ok: true, data: [...mine.map(toMyReport), ...merged] });
  });

  /**
   * 다른 기기에서 내 신고 불러오기 — 접수번호와 확인 코드가 맞으면 이 기기용 소유 토큰을 새로 발급한다.
   * 맞지 않으면 어느 쪽이 틀렸는지 알려 주지 않는다.
   */
  app.post("/api/reports/recover", rateLimit("recover", LIMITS.recover), async (req, res) => {
    const school = findSchool(req.body?.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const reportId = typeof req.body?.reportId === "string" ? req.body.reportId.trim().toUpperCase() : "";
    const code = normalizeRecoveryCode(req.body?.code);
    if (!/^REP-\d{8}-\d{4,}$/.test(reportId) || !code) return safeError(res, 400, "접수번호와 확인 코드를 정확히 입력해주세요.");
    const codeHash = hashRecoveryCode(code);
    const { token, hash } = issueOwnerToken();

    let restored: StoredReport | null;
    try {
      restored = await withReportsLock(async () => {
        const all = loadAllReports();
        const report = all.find((r) => r.id === reportId && r.schoolId === school.id && (!r.deletedAt || r.mergedInto));
        if (!report || !safeHashEqual(report.recoveryCodeHash, codeHash)) return null;
        report.extraOwnerTokenHashes = [...(report.extraOwnerTokenHashes ?? []), hash].slice(-MAX_EXTRA_OWNERS);
        // updatedAt 은 바꾸지 않는다. 기기 연결은 신고 내용의 변경이 아니다.
        await saveReports(all);
        return report;
      });
    } catch (err) {
      return safeError(res, 500, "신고를 불러오지 못했습니다. 잠시 후 다시 시도해주세요.", err);
    }
    if (!restored) return safeError(res, 404, "접수번호나 확인 코드가 맞지 않습니다.");
    const mergedTarget = restored.mergedInto ? loadAllReports().find((item) => item.id === restored!.mergedInto && !item.deletedAt) : undefined;
    if (restored.mergedInto && !mergedTarget) return safeError(res, 404, "접수번호나 확인 코드가 맞지 않습니다.");
    return res.json({ ok: true, ownerToken: token, data: mergedTarget ? toMergedMyReport(restored, mergedTarget) : toMyReport(restored) });
  });

  /** 기기마다 한 번만 셀 수 있도록 해시 목록으로 저장한다. 목록이 끝없이 커지지 않게 상한을 둔다. */
  const MAX_ME_TOO = 2000;

  /**
   * "나도 겪었어요" — 같은 문제를 겪은 학생이 새 신고 대신 기존 신고에 공감한다.
   * 로그인이 없으므로 브라우저의 기기 토큰으로 중복을 막는다.
   */
  app.post("/api/reports/:id/me-too", rateLimit("meToo", LIMITS.meToo), async (req, res) => {
    const school = findSchool(req.body?.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const hash = deviceHash(req.body?.deviceToken, "metoo");
    if (!hash) return safeError(res, 400, "요청이 올바르지 않습니다.");
    const add = req.body?.action !== "remove";

    try {
      const count = await withReportsLock(async () => {
        const all = loadAllReports();
        // 학교만 보는 신고는 다른 학생에게 보이지 않으므로 공감도 받지 않는다.
        const report = all.find((r) => r.id === req.params.id && r.schoolId === school.id && !r.deletedAt && r.moderationStatus !== "held" && r.visibility !== "private");
        if (!report) return null;
        // 처리 완료 뒤에 새로 공감하면 그 기기가 "진짜 고쳐졌나요?" 에 표를 낼 수 있게 된다. 장난으로 다시 열지 못하게 막는다.
        if (add && report.status === "completed") return "completed" as const;
        const set = new Set(report.meTooHashes ?? []);
        const before = set.size;
        if (add && set.size < MAX_ME_TOO) set.add(hash);
        if (!add) set.delete(hash);
        if (set.size !== before) {
          report.meTooHashes = [...set];
          // updatedAt 은 바꾸지 않는다. 공감 수는 처리 상태 변경이 아니므로 AI 요약 캐시 등에 영향을 주지 않는다.
          await saveReports(all);
        }
        return set.size;
      });
      if (count === null) return safeError(res, 404, "해당 신고를 찾을 수 없습니다.");
      if (count === "completed") return safeError(res, 409, "이미 처리 완료된 신고예요. 아직 그대로라면 새로 신고해 주세요.");
      return res.json({ ok: true, meTooCount: count, joined: add });
    } catch (err) {
      return safeError(res, 500, "공감을 저장하지 못했습니다.", err);
    }
  });

  /**
   * "진짜 고쳐졌나요?" — 처리 완료된 신고에, 공감했던 학생이 고쳐졌는지 알려 준다(reportVerify.ts).
   * "아직 그대로예요" 가 충분히 모이면 신고를 다시 "확인 중" 으로 돌리고 신고한 학생에게도 알린다.
   */
  app.post("/api/reports/:id/verify", rateLimit("verify", LIMITS.verify), async (req, res) => {
    const school = findSchool(req.body?.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const hash = deviceHash(req.body?.deviceToken, "metoo");
    if (!hash || typeof req.body?.fixed !== "boolean") return safeError(res, 400, "요청이 올바르지 않습니다.");
    const fixed: boolean = req.body.fixed;

    type VerifyOutcome = { error: 404 | 403 | 409 | 429 } | { report: StoredReport; counts: { fixed: number; notFixed: number }; reopened: boolean };
    let outcome: VerifyOutcome;
    try {
      outcome = await withReportsLock(async (): Promise<VerifyOutcome> => {
        const all = loadAllReports();
        const report = all.find((r) => r.id === req.params.id && r.schoolId === school.id && !r.deletedAt && r.moderationStatus !== "held" && r.visibility !== "private");
        if (!report) return { error: 404 };
        if (report.status !== "completed") return { error: 409 };
        if (!report.meTooHashes?.includes(hash)) return { error: 403 };
        const now = new Date();
        const votes = castVote(report, hash, fixed, now);
        if (!votes) return { error: 429 };
        report.verifications = votes;
        const counts = verificationCounts(report);
        const reopened = shouldReopen(counts);
        if (reopened) {
          const at = now.toISOString();
          addHistory(report, { actor: "system", action: "verify", to: `공감 학생 확인: 아직 그대로 ${counts.notFixed}명 · 고쳐짐 ${counts.fixed}명` }, at);
          addHistory(report, { actor: "system", action: "status", from: "completed", to: "reviewing" }, at);
          report.status = "reviewing";
          report.completedAt = null;
          report.updatedAt = at;
        }
        // 확인 표는 처리 상태 변경이 아니므로 다시 열린 경우가 아니면 updatedAt 을 바꾸지 않는다.
        await saveReports(all);
        return { report, counts, reopened };
      });
    } catch (err) {
      return safeError(res, 500, "응답을 저장하지 못했습니다.", err);
    }
    if ("error" in outcome) {
      if (outcome.error === 404) return safeError(res, 404, "해당 신고를 찾을 수 없습니다.");
      if (outcome.error === 403) return safeError(res, 403, "‘나도 겪었어요’를 눌렀던 학생만 확인할 수 있어요.");
      if (outcome.error === 429) return safeError(res, 429, "확인이 너무 많이 모였어요.");
      return safeError(res, 409, "처리 완료된 신고만 확인할 수 있어요.");
    }
    if (outcome.reopened) {
      reportsChanged();
      notifyReporter(outcome.report, { status: { from: "completed", to: "reviewing" } });
    }
    return res.json({ ok: true, verification: outcome.counts, reopened: outcome.reopened, status: outcome.report.status, myVote: fixed });
  });

  /**
   * 처리 완료 후 만족도 확인 — 신고한 학생만 응답할 수 있다(소유 토큰으로 확인).
   * "아직 해결되지 않았어요" 를 고르면 신고를 다시 "확인 중" 으로 돌린다.
   */
  app.post("/api/reports/:id/feedback", rateLimit("feedback", LIMITS.feedback), async (req, res) => {
    const school = findSchool(req.body?.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    if (typeof req.body?.resolved !== "boolean") return safeError(res, 400, "해결 여부를 선택해주세요.");
    const resolved: boolean = req.body.resolved;
    const comment = typeof req.body?.comment === "string" ? maskProfanity(req.body.comment.trim()).text : "";
    if (comment.length > 500) return safeError(res, 400, "의견은 500자를 넘을 수 없습니다.");
    const hashes = ownerTokenHashes(req.body?.tokens);

    let result: "ok" | 404 | 403 | 409;
    let saved: StoredReport | null = null;
    try {
      result = await withReportsLock(async () => {
        const all = loadAllReports();
        const report = all.find((r) => r.id === req.params.id && r.schoolId === school.id && !r.deletedAt);
        if (!report) return 404;
        if (!ownsReport(report, hashes)) return 403;
        if (report.status !== "completed") return 409;
        // 이번 완료에 이미 응답했으면 다시 받지 않는다. "아직 그대로예요" 뒤 다시 완료되면 새로 응답할 수 있다.
        if (!feedbackPending(report)) return 409;

        const now = new Date().toISOString();
        report.feedback = { resolved, comment: comment || null, at: now };
        addHistory(report, { actor: "reporter", action: "feedback", to: resolved ? "해결됨" : "미해결" }, now);
        if (!resolved) {
          addHistory(report, { actor: "reporter", action: "status", from: "completed", to: "reviewing" }, now);
          report.status = "reviewing";
          // 다시 완료될 때 새 완료 시각이 기록되도록 비운다.
          report.completedAt = null;
        }
        report.updatedAt = now;
        await saveReports(all);
        saved = report;
        return "ok";
      });
    } catch (err) {
      return safeError(res, 500, "응답을 저장하지 못했습니다.", err);
    }
    if (result === 404) return safeError(res, 404, "해당 신고를 찾을 수 없습니다.");
    if (result === 403) return safeError(res, 403, "이 브라우저에서 접수한 신고만 응답할 수 있습니다.");
    if (result === 409) return safeError(res, 409, "처리 완료된 신고에 한 번만 응답할 수 있습니다.");
    reportsChanged();
    return res.json({ ok: true, data: toMyReport(saved as unknown as StoredReport) });
  });

  /**
   * 추가 설명 — 신고한 학생이 접수 뒤에 설명이나 사진을 덧붙인다(소유 토큰으로 확인).
   * 학교 답변에 이어 "아직 그대로예요, 이 사진을 보세요" 처럼 대화를 이어 갈 수 있다.
   * 공개 목록에는 나오지 않고 신고한 학생과 운영진·교사만 본다. 글과 사진은 신고와 같은 안전성 검사를 거친다.
   */
  app.post("/api/reports/:id/followups", rateLimit("followup", LIMITS.followup), async (req, res) => {
    const school = findSchool(req.body?.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const hashes = ownerTokenHashes(req.body?.tokens);
    const rawText = typeof req.body?.text === "string" ? req.body.text.trim() : "";
    if (rawText.length < 2 || rawText.length > 1000) return safeError(res, 400, "추가 설명은 2~1000자로 적어주세요.");
    const parsedPhotos = parseIncomingPhotos({ photos: Array.isArray(req.body?.photos) ? req.body.photos : [] });
    if (!parsedPhotos.ok) return safeError(res, 400, parsedPhotos.error);
    if (parsedPhotos.photos.length > MAX_FOLLOWUP_PHOTOS) return safeError(res, 400, `추가 설명에는 사진을 ${MAX_FOLLOWUP_PHOTOS}장까지 붙일 수 있습니다.`);

    // 먼저 주인인지 확인한다. 아니면 사진을 올리거나 검사하지 않는다.
    const target = loadAllReports().find((r) => r.id === req.params.id && r.schoolId === school.id && !r.deletedAt);
    if (!target) return safeError(res, 404, "해당 신고를 찾을 수 없습니다.");
    if (!ownsReport(target, hashes)) return safeError(res, 403, "이 기기에서 접수했거나 불러온 신고에만 설명을 덧붙일 수 있습니다.");
    if ((target.followups ?? []).length >= MAX_FOLLOWUPS) return safeError(res, 409, `추가 설명은 신고 하나에 ${MAX_FOLLOWUPS}번까지 남길 수 있습니다.`);

    const text = maskProfanity(rawText).text;
    const moderation = await moderateReport("", text, photosAsAttachments(parsedPhotos.photos).map((photo) => photo.dataUrl));
    let storedPhotos: StoredPhoto[];
    try {
      storedPhotos = await uploadPhotos(parsedPhotos.photos);
    } catch (err) {
      return safeError(res, 503, "사진을 저장하지 못했습니다. 잠시 후 다시 시도하거나 사진을 빼고 보내주세요.", err);
    }
    const followup: ReportFollowup = {
      id: `F${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}`,
      at: new Date().toISOString(),
      text,
      photos: storedPhotos,
      held: moderation.hold,
      heldReason: moderation.reason,
    };

    let saved: StoredReport | 403 | 404 | 409;
    try {
      saved = await withReportsLock(async () => {
        const all = loadAllReports();
        const report = all.find((r) => r.id === req.params.id && r.schoolId === school.id && !r.deletedAt);
        if (!report) return 404;
        if (!ownsReport(report, hashes)) return 403;
        if ((report.followups ?? []).length >= MAX_FOLLOWUPS) return 409;
        report.followups = [...(report.followups ?? []), followup];
        addHistory(report, { actor: "reporter", action: "followup", to: storedPhotos.length ? `추가 설명 (사진 ${storedPhotos.length}장)` : "추가 설명" }, followup.at);
        // updatedAt 은 바꾸지 않는다. 공개 내용이 바뀐 것이 아니다.
        await saveReports(all);
        return report;
      });
    } catch (err) {
      await removePhotos(storedPhotos);
      return safeError(res, 500, "추가 설명을 저장하지 못했습니다.", err);
    }
    if (typeof saved === "number") {
      await removePhotos(storedPhotos);
      return saved === 409 ? safeError(res, 409, `추가 설명은 신고 하나에 ${MAX_FOLLOWUPS}번까지 남길 수 있습니다.`) : safeError(res, saved, "해당 신고를 찾을 수 없습니다.");
    }

    // 운영진에게 알린다 ("모든 신고" 알림이 켜져 있을 때). 내용은 앞부분만, 사진은 장수만 보낸다.
    if (process.env.NOTIFY_WEBHOOK_URL && loadNotificationSettings().allReports) {
      const link = publicBaseUrl();
      void sendText([
        `📝 신고 추가 설명 — ${school.schoolName} ${saved.id}${followup.held ? " (안전성 확인 필요)" : ""}`,
        text.slice(0, 300),
        storedPhotos.length ? `사진 ${storedPhotos.length}장` : null,
        link ? `${link} → 운영진 화면에서 확인` : null,
      ].filter(Boolean).join("\n"), process.env, "추가 설명");
    }
    return res.status(201).json({ ok: true, data: toMyReport(saved) });
  });

  /**
   * 접수 직전의 사전 확인 (§16).
   *
   * 프론트엔드가 이미 /api/reports/analyze 로 확인을 마쳤다면 그 세션을 그대로 쓴다 (추가 호출 없음).
   * 세션 없이 곧바로 이 API 를 호출한 경우(개발자도구·외부 스크립트)에도
   * 서버가 한 번 확인해서 애매한 신고가 그대로 저장되지 않게 한다.
   *
   * 확인 자체가 실패하면 접수를 막지 않는다. 위험도 분석과 같은 원칙이다 —
   * 부가 기능의 장애가 신고 접수를 막아서는 안 된다.
   */
  type ClarityGate =
    | { proceed: true; description: string; locationDetail: string | null; session: ClarifySession | null }
    | { proceed: false; sessionId: string; question: string; missingField: string | null };

  async function resolveClarityForSubmission(body: Record<string, any>): Promise<ClarityGate> {
    const location = String(body.location).trim();
    const category = String(body.category).trim();
    const description = String(body.description).trim();

    // 학생이 직접 적은 상세 위치가 최우선이다. AI 추출값보다 신뢰도가 높다.
    const manualDetail =
      typeof body.locationDetail === "string"
        ? normalizeLocationText(body.locationDetail).slice(0, FIELD_LIMITS.locationDetail.max)
        : "";

    // 1) 프론트엔드가 마친 확인 세션 — 내용이 그대로여야 인정한다.
    //    확인 후 본문을 고쳤다면 그 세션의 판단은 더 이상 이 신고에 대한 것이 아니다.
    const session = getClarifySession(body.clarifySessionId);
    if (
      session &&
      session.schoolId === body.schoolId &&
      session.location === location &&
      session.category === category &&
      session.baseDescription.trim() === description
    ) {
      const settled =
        session.verdict?.status === "ready" || session.turns.length >= MAX_CLARIFY_QUESTIONS;
      if (settled) {
        return {
          proceed: true,
          description: composeDescription(session),
          locationDetail: manualDetail || session.verdict?.location_detail || null,
          session,
        };
      }
    }

    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      return { proceed: true, description, locationDetail: manualDetail || null, session: null };
    }

    // 2) 세션이 없으면 서버가 직접 한 번 확인한다.
    try {
      const verdict = await analyzeClarity({ location, category, description, turns: [] }, apiKey);

      if (verdict.status === "needs_more_information" && verdict.question) {
        const fresh = createClarifySession(location, category, description, body.schoolId);
        fresh.verdict = verdict;
        return {
          proceed: false,
          sessionId: fresh.id,
          question: verdict.question,
          missingField: verdict.missing_field,
        };
      }

      return {
        proceed: true,
        description,
        locationDetail: manualDetail || verdict.location_detail || null,
        session: null,
      };
    } catch (err) {
      console.error("[clarify] 접수 전 확인 실패:", err instanceof Error ? err.message : err);
      return { proceed: true, description, locationDetail: manualDetail || null, session: null };
    }
  }

  /** 신고 등록 */
  app.post("/api/reports", rateLimit("submit", LIMITS.submitReport), async (req, res) => {
    const school = findSchool(req.body?.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const allowedLocations = school.locationTypes?.map((entry) => entry.type) ?? [...new Set(school.locations.map((entry) => entry.type)), "기타"];
    // 1) 입력값 검증 — 프론트엔드 검증을 신뢰하지 않는다 (§21, §29)
    const validation = validateReportInput(req.body || {}, allowedLocations, ISSUE_CATEGORIES);
    if (!validation.ok) {
      return safeError(res, 400, validation.error || "입력값이 올바르지 않습니다.");
    }
    // 사진은 형식·장수·크기를 확인하고 실제 이미지인지(파일 앞부분)까지 본다.
    const parsedPhotos = parseIncomingPhotos(req.body);
    if (!parsedPhotos.ok) return safeError(res, 400, parsedPhotos.error);
    const incomingPhotos = parsedPhotos.photos;
    // 휴대폰으로 잰 소음 (선택). 숫자만 받는다.
    const noise = parseNoiseMeasurement(req.body.noise);
    if (noise === "invalid") return safeError(res, 400, "소음 측정값이 올바르지 않습니다. 다시 재거나 빼고 접수해주세요.");
    const selectedLocationId = typeof req.body.locationId === "string" ? req.body.locationId : "";
    const selectedLocation = selectedLocationId ? school.locations.find((entry) => entry.id === selectedLocationId) : undefined;
    if (selectedLocationId && (!selectedLocation || selectedLocation.type !== req.body.location)) {
      return safeError(res, 400, "선택한 세부 위치가 해당 학교의 위치 목록과 일치하지 않습니다.");
    }
    const hasManualLocation = [req.body.locationDetail, req.body.buildingName, req.body.floor, req.body.className, req.body.roomName].some((value) => typeof value === "string" && value.trim());
    if (!selectedLocation && !hasManualLocation && !isDetailOptional(school.id, String(req.body.location ?? ""))) {
      return safeError(res, 400, "세부 위치를 선택하거나 직접 입력해주세요.");
    }
    const department = typeof req.body.department === "string" ? req.body.department.trim() : "";
    if (department && !school.departments.some((entry) => entry.name === department)) {
      return safeError(res, 400, "선택한 학과가 학교 공식 정보와 일치하지 않습니다.");
    }
    const gradeInput = typeof req.body.grade === "string" ? req.body.grade.trim() : "";
    const className = typeof req.body.className === "string" ? req.body.className.trim() : "";
    if ((department || gradeInput || className) && String(req.body.location).trim() !== "교실") {
      return safeError(res, 400, "학과·학년·반 정보는 교실 신고에만 사용할 수 있습니다.");
    }
    if (gradeInput && (!/^[1-3]$/.test(gradeInput) || (department && school.departments.find((entry) => entry.name === department)?.classesByGrade[Number(gradeInput) - 1] === 0))) {
      return safeError(res, 400, "선택한 학년·학과가 학교 공식 현황과 일치하지 않습니다.");
    }

    // 1-2) 사전 확인 — 충분히 명확해지기 전에는 DB 에 저장하지 않는다 (§16)
    let clarity: ClarityGate;
    try {
      clarity = await resolveClarityForSubmission(req.body);
    } catch (err) {
      return safeError(res, 500, "신고를 저장하지 못했습니다. 잠시 후 다시 시도해주세요.", err);
    }

    if (!clarity.proceed) {
      return res.status(422).json({
        ok: false,
        status: "needs_more_information",
        question: clarity.question,
        missingField: clarity.missingField,
        sessionId: clarity.sessionId,
        error: "신고 내용을 조금만 더 알려주세요.",
      });
    }

    // 2) 욕설/유해 표현 자동 마스킹
    //
    //    접수를 거부하지 않고 해당 표현만 #### 로 가린다.
    //    학생이 흥분한 상태로 쓴 신고도 시설 문제 자체는 유효한 정보이므로,
    //    표현만 걸러내고 내용은 살리는 편이 낫다.
    //
    //    1차: 규칙 기반 (즉시·무료·결정론적)
    //    2차: AI 가 찾아낸 표현 (아래 위험도 분석 응답에서 함께 받는다)
    //
    //    대상은 추가 확인 답변까지 합쳐진 본문이다. 답변에 들어간 표현도 걸러야 한다.
    const maskedTitle = maskProfanity(req.body.title);
    const maskedDescription = maskProfanity(clarity.description);
    // 직접 적은 위치도 공개 목록과 현황판에 그대로 나오므로 똑같이 가린다.
    const maskedPlace = {
      locationDetail: maskProfanity(clarity.locationDetail),
      buildingName: maskProfanity(typeof req.body.buildingName === "string" ? req.body.buildingName.trim().slice(0, 100) : ""),
      floor: maskProfanity(typeof req.body.floor === "string" ? req.body.floor.trim().slice(0, 40) : ""),
      className: maskProfanity(className.slice(0, 40)),
      roomName: maskProfanity(typeof req.body.roomName === "string" ? req.body.roomName.trim().slice(0, 100) : ""),
    };

    try {
      // 반복 신고 집계용 스냅샷. 저장은 아래에서 잠금을 잡고 최신 목록을 다시 읽어 수행한다.
      const reports = loadAllReports();
      const now = new Date();

      // 1차 마스킹이 적용된 텍스트를 기준으로 삼는다.
      let description = maskedDescription.text.trim();
      const location = String(req.body.location).trim();
      const category = String(req.body.category).trim();
      let title =
        maskedTitle.text && maskedTitle.text.trim()
          ? maskedTitle.text.trim()
          : `${location} ${category} 불편 신고`;

      // 3) 위험도 분석 (실패해도 접수 자체는 성공시킨다)
      const active = reports.filter((r) => !r.deletedAt && r.schoolId === school.id);
      const repeat = buildRepeatContext(active, school.id, location, category);
      const { analysis, error: riskError } = await runRiskAnalysis(
        description,
        [school.schoolName, location, selectedLocation?.name, req.body.buildingName, req.body.floor].filter(Boolean).join(" · "),
        category,
        repeat
      );

      // 3-2) AI 가 추가로 찾아낸 표현을 2차 마스킹한다.
      //      치환은 서버가 수행한다. AI 가 고쳐 쓴 문장을 그대로 받으면
      //      신고 내용 자체가 바뀔 수 있기 때문이다.
      let aiMaskCount = 0;
      const place = { locationDetail: maskedPlace.locationDetail.text, buildingName: maskedPlace.buildingName.text, floor: maskedPlace.floor.text, className: maskedPlace.className.text, roomName: maskedPlace.roomName.text };
      if (analysis && analysis.offensive_terms.length > 0) {
        const d = maskTerms(description, analysis.offensive_terms);
        const ti = maskTerms(title, analysis.offensive_terms);
        description = d.text;
        title = ti.text;
        aiMaskCount = d.count + ti.count;
        for (const key of Object.keys(place) as Array<keyof typeof place>) {
          const masked = maskTerms(place[key], analysis.offensive_terms);
          place[key] = masked.text;
          aiMaskCount += masked.count;
        }
      }

      const placeMaskCount = Object.values(maskedPlace).reduce((sum, item) => sum + item.count, 0);
      const maskedCount = maskedTitle.count + maskedDescription.count + placeMaskCount + aiMaskCount;

      const photoAttachments = photosAsAttachments(incomingPhotos);
      const moderation = await moderateReport(title, [description, ...Object.values(place)].filter(Boolean).join("\n"), photoAttachments.map((photo) => photo.dataUrl));

      // 사진은 신고 목록과 따로 저장한다. 실패하면 사진 없이 접수하지 않고 다시 시도하도록 알린다.
      let storedPhotos: StoredPhoto[];
      try {
        storedPhotos = await uploadPhotos(incomingPhotos);
      } catch (err) {
        return safeError(res, 503, "사진을 저장하지 못했습니다. 잠시 후 다시 시도하거나 사진을 빼고 접수해주세요.", err);
      }

      // 4) 익명 소유 토큰 — 원본은 응답으로 1회만 전달하고 DB 에는 해시만 남긴다
      const { token: ownerToken, hash: ownerTokenHash } = issueOwnerToken();
      // 다른 기기에서 다시 불러올 때 쓰는 확인 코드. 이것도 응답으로 한 번만 보여 주고 해시만 남긴다.
      const { code: recoveryCode, hash: recoveryCodeHash } = issueRecoveryCode();
      // 반복 신고 판단용 기기 해시. 토큰이 없거나 형식이 틀리면 판단 없이 접수한다.
      const reporterHash = deviceHash(req.body.deviceToken, "reporter");

      const newReport: StoredReport = {
        id: "",
        schoolId: school.id,
        schoolName: school.schoolName,
        locationId: selectedLocation?.id ?? null,
        locationType: location,
        buildingName: place.buildingName || null,
        floor: place.floor || null,
        department: department || null,
        grade: gradeInput || null,
        className: place.className || null,
        roomName: place.roomName || null,
        title,
        location,
        locationDetail: place.locationDetail || null,
        category,
        description,
        attachmentUrl: null,
        attachmentName: null,
        attachmentSize: null,
        photos: storedPhotos,
        noise,
        status: "pending",
        moderationStatus: moderation.hold ? "held" : "approved",
        moderationReason: moderation.reason,
        riskAnalysis: analysis,
        riskAnalysisError: riskError,
        ownerTokenHash,
        recoveryCodeHash,
        reporterHash,
        // 학교만 보기 — 공개 목록·통계에 나오지 않고 신고한 학생과 운영진·교사만 본다.
        ...(req.body.private === true ? { visibility: "private" as const } : {}),
        deletedAt: null,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };

      // 위험도 분석·검사를 기다리는 동안 다른 신고가 저장됐을 수 있다.
      // 접수번호는 저장 직전의 최신 목록에서 매겨야 중복되지 않는다.
      await withReportsLock(async () => {
        const latest = loadAllReports();
        // 반복 신고 판단도 최신 목록으로 한다. 동시에 몰아 보낸 신고도 정확히 센다.
        const reporter = evaluateReporter(
          reporterHash,
          reporterHash ? latest.filter((r) => r.reporterHash === reporterHash).map((r) => r.createdAt) : [],
          loadBlockedReporters(),
          now.getTime()
        );
        if (reporter.hold && newReport.moderationStatus !== "held") {
          newReport.moderationStatus = "held";
          newReport.moderationReason = reporter.reason;
        }
        newReport.id = nextReportId(latest, now);
        latest.unshift(newReport);
        await saveReports(latest);
      }).catch(async (err) => {
        // 신고가 저장되지 않았으면 올려 둔 사진도 남기지 않는다.
        await removePhotos(storedPhotos);
        throw err;
      });

      // 접수가 끝났으면 대화 상태를 더 들고 있을 이유가 없다.
      if (clarity.session) dropClarifySession(clarity.session.id);

      notifyNewReport(newReport, incomingPhotos);

      return res.status(201).json({
        ok: true,
        data: toMyReport(newReport),
        // 브라우저가 저장해야 "내 신고" 에서 다시 찾을 수 있다.
        ownerToken,
        // 기기를 바꿔도 접수번호와 이 코드로 다시 불러올 수 있다. 다시 보여 줄 수 없으므로 화면에서 꼭 안내한다.
        recoveryCode,
        // 부적절한 표현이 가려졌다면 사용자에게 알린다.
        masked: maskedCount > 0,
        maskedCount,
        heldForReview: newReport.moderationStatus === "held",
      });
    } catch (err) {
      return safeError(res, 500, "신고를 저장하지 못했습니다. 잠시 후 다시 시도해주세요.", err);
    }
  });

  /** 화면이 켤 기능. 서버 설정에 따라 다르다. */
  app.get("/api/features", (_req, res) => {
    return res.json({ ok: true, photoDraft: Boolean(process.env.OPENAI_API_KEY) });
  });

  /**
   * 사진 한 장으로 신고 시작 (photoDraft.ts) — 사진을 보고 제목·장소·문제 종류·설명 초안을 만든다.
   * 아무것도 저장하지 않는다. 사진은 학생이 접수할 때 신고와 함께 따로 올라간다.
   */
  app.post("/api/reports/photo-draft", rateLimit("photoDraft", LIMITS.photoDraft), async (req, res) => {
    const school = findSchool(req.body?.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) return safeError(res, 503, "지금은 사진 분석을 쓸 수 없어요. 아래에서 직접 작성해 주세요.");
    const decoded = decodePhotoDataUrl(req.body?.photo);
    if (!decoded.ok) return safeError(res, 400, decoded.error);
    const locationTypes = school.locationTypes?.map((entry) => entry.type) ?? [...new Set(school.locations.map((entry) => entry.type)), "기타"];
    try {
      const { model: _model, ...draft } = await draftFromPhoto(`data:${decoded.type};base64,${decoded.buffer.toString("base64")}`, { schoolName: school.schoolName, locationTypes, categories: [...ISSUE_CATEGORIES] }, apiKey);
      return res.json({ ok: true, draft });
    } catch (err) {
      return safeError(res, 502, "사진을 분석하지 못했어요. 잠시 후 다시 시도하거나 직접 작성해 주세요.", err);
    }
  });
}
