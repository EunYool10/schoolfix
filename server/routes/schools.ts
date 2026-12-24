/**
 * 학교 추가 신청 처리와 운영진이 화면에서 등록한 학교 (운영진만).
 */

import { safeError } from "../api/serverSecurity";
import type { SchoolCatalogEntry } from "../types";
import type { RouteContext } from "./context";

/** 운영진이 학교를 등록할 때 쓰는 기본 위치 유형. 공식 확인 전이므로 모두 확인 필요 상태다. */
const DEFAULT_LOCATION_TYPES = ["교실", "복도", "화장실", "계단", "급식실", "체육관", "운동장", "도서관", "특별실", "보건·상담", "학습공간", "공용공간"]
  .map((type) => ({ type, verificationStatus: "needs_review" }))
  .concat([{ type: "기타", verificationStatus: "user_entered" }]);

export function registerSchoolAdminRoutes(ctx: RouteContext) {
  const {
    app, loadSeedSchools, withDocLock, loadSchoolApplications, storeSchemaHint: STORE_SCHEMA_HINT,
    loadCustomSchools, saveCustomSchools, audit, saveSchoolApplications, requireStaff,
  } = ctx;

  app.get("/api/staff/school-applications", (req, res) => {
    if (!requireStaff(req, res)) return;
    return res.json({ ok: true, data: loadSchoolApplications() });
  });

  app.patch("/api/staff/school-applications/:id", async (req, res) => {
    if (!requireStaff(req, res)) return;
    const action = req.body?.action;
    if (action !== "mark-reviewed" && action !== "mark-new") return safeError(res, 400, "신청 처리 상태가 올바르지 않습니다.");
    try {
      const found = await withDocLock("school_applications", async () => {
        const applications = loadSchoolApplications();
        const application = applications.find((item) => item.id === req.params.id);
        if (!application) return false;
        application.status = action === "mark-reviewed" ? "reviewed" : "new";
        application.updatedAt = new Date().toISOString();
        await saveSchoolApplications(applications);
        return true;
      });
      return found ? res.json({ ok: true }) : safeError(res, 404, "학교 신청을 찾을 수 없습니다.");
    } catch {
      return safeError(res, 500, "신청 상태를 저장하지 못했습니다.");
    }
  });

  app.delete("/api/staff/school-applications/:id", async (req, res) => {
    if (!requireStaff(req, res)) return;
    try {
      const found = await withDocLock("school_applications", async () => {
        const applications = loadSchoolApplications();
        const remaining = applications.filter((item) => item.id !== req.params.id);
        if (remaining.length === applications.length) return false;
        await saveSchoolApplications(remaining);
        return true;
      });
      return found ? res.json({ ok: true }) : safeError(res, 404, "학교 신청을 찾을 수 없습니다.");
    } catch {
      return safeError(res, 500, "학교 신청을 삭제하지 못했습니다.");
    }
  });

  /** 운영진이 화면에서 등록한 학교 목록 */
  app.get("/api/staff/schools", (req, res) => {
    if (!requireStaff(req, res)) return;
    return res.json({
      ok: true,
      data: loadCustomSchools().map(({ id, schoolName, officialWebsite, address, highSchoolType, supportStatus, verifiedAt }) => ({ id, schoolName, officialWebsite, address, highSchoolType, supportStatus, verifiedAt })),
    });
  });

  /**
   * 학교 추가 신청을 승인하고 학교를 등록한다. 재배포 없이 바로 학교 선택 화면에 나타난다.
   * 시설 정보는 공식 확인 전이므로 기본 위치 유형만 "확인 필요" 상태로 둔다.
   */
  app.post("/api/staff/schools", async (req, res) => {
    const session = requireStaff(req, res);
    if (!session) return;
    const body = req.body || {};
    const id = typeof body.id === "string" ? body.id.trim().toLowerCase() : "";
    const schoolName = typeof body.schoolName === "string" ? body.schoolName.trim() : "";
    const officialWebsite = typeof body.officialWebsite === "string" ? body.officialWebsite.trim() : "";
    const address = typeof body.address === "string" ? body.address.trim() : "";
    const highSchoolType = ["일반고", "특성화고", "특목고"].includes(body.highSchoolType) ? body.highSchoolType as SchoolCatalogEntry["highSchoolType"] : undefined;
    const applicationId = typeof body.applicationId === "string" ? body.applicationId : "";

    if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(id)) return safeError(res, 400, "학교 ID는 영문 소문자·숫자·하이픈 2~40자로 입력해주세요. (예: gm-h)");
    if (!schoolName || schoolName.length > 100) return safeError(res, 400, "학교 이름을 확인해주세요.");
    if (!address || address.length > 200) return safeError(res, 400, "학교 주소를 확인해주세요.");
    try {
      const url = new URL(officialWebsite);
      if (!["http:", "https:"].includes(url.protocol) || officialWebsite.length > 500) throw new Error("invalid");
    } catch {
      return safeError(res, 400, "학교 공식 홈페이지 주소를 확인해주세요.");
    }

    const today = new Date().toISOString().slice(0, 10);
    const entry: SchoolCatalogEntry = {
      id, schoolName, officialWebsite, address, highSchoolType,
      supportStatus: "active",
      verificationStatus: "needs_review",
      verifiedAt: today,
      sourceUrl: officialWebsite,
      departments: [],
      locationTypes: DEFAULT_LOCATION_TYPES,
      locations: [],
    };
    let conflict: string | null = null;
    try {
      conflict = await withDocLock("custom_schools", async () => {
        // 중복 확인도 잠금 안에서 한다. 두 운영진이 같은 학교를 동시에 등록해도 하나만 들어간다.
        const existing = [...loadSeedSchools(), ...loadCustomSchools()];
        if (existing.some((school) => school.id === id)) return "이미 사용 중인 학교 ID입니다.";
        if (existing.some((school) => school.schoolName === schoolName && school.supportStatus === "active")) return "같은 이름의 학교가 이미 지원 중입니다.";
        await saveCustomSchools([...loadCustomSchools(), entry]);
        return null;
      });
    } catch (err) {
      return safeError(res, 500, STORE_SCHEMA_HINT, err);
    }
    if (conflict) return safeError(res, 409, conflict);
    audit(session, "school.register", id, schoolName);

    if (applicationId) {
      // 학교 등록은 이미 끝났다. 신청함 표시만 실패한 경우 등록을 되돌리지 않는다.
      await withDocLock("school_applications", async () => {
        const applications = loadSchoolApplications();
        const application = applications.find((item) => item.id === applicationId);
        if (!application) return;
        application.status = "reviewed";
        application.registeredSchoolId = id;
        application.updatedAt = new Date().toISOString();
        await saveSchoolApplications(applications);
      }).catch((err) => console.error("[schools] 신청 상태 갱신 실패:", err));
    }
    return res.status(201).json({ ok: true, data: { id, schoolName } });
  });

  /** 운영진이 등록한 학교의 지원 중지. 기존 신고는 남지만 학교 선택 화면에서 사라진다. */
  app.delete("/api/staff/schools/:id", async (req, res) => {
    const session = requireStaff(req, res);
    if (!session) return;
    let stopped: string | null = null;
    try {
      stopped = await withDocLock("custom_schools", async () => {
        const list = loadCustomSchools();
        const target = list.find((school) => school.id === req.params.id);
        if (!target) return null;
        target.supportStatus = "rejected";
        await saveCustomSchools(list);
        return target.schoolName;
      });
    } catch (err) {
      return safeError(res, 500, STORE_SCHEMA_HINT, err);
    }
    if (!stopped) return safeError(res, 404, "운영진이 등록한 학교만 지원을 중지할 수 있습니다.");
    audit(session, "school.stop", req.params.id, stopped);
    return res.json({ ok: true });
  });
}
