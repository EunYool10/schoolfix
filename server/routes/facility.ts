/**
 * 시설 관리 라우트 — 학교 지도 · 수리 작업 · 시설 관리 지표
 *
 * 저장: 설정 문서(settings)의 facilityMaps · workOrders. Supabase 표 제약(schoolfix_store_key_check)을
 * 바꾸지 않아도 되게 안내·정기 점검과 같은 문서에 둔다. 읽을 때마다 normalize* 로 옛 형식을 지금 형식으로 맞춘다.
 * 신고와 위치 점의 연결은 신고(mapSpotId)에 둔다.
 *
 * 권한
 *  - 보기·신고 위치 지정·수리 작업 만들기/고치기/사진: 운영진 또는 그 학교 교사
 *  - 지도 고치기·도면 올리기·수리 작업 지우기(개인 계정)·모든 학교 지표: 운영진
 * 도면과 수리 사진은 공개하지 않는다. 그 학교를 맡은 운영진·교사만 /api/photos 로 연다.
 */

import { safeError } from "../api/serverSecurity";
import { PHOTO_ID_PATTERN, type StoredPhoto } from "../api/photoStore";
import { ISSUE_CATEGORIES } from "../../src/types";
import { findFloor, normalizeFacilityMaps, readMapStructure, spotIndex, spotLabel, FACILITY_MAP_VERSION } from "../../src/utils/facilityMap";
import { applyWorkOrderInput, nextWorkOrderId, normalizeWorkOrders, readWorkOrderInput, WORK_ORDER_LIMITS, WORK_ORDER_STATUS_LABEL, WORK_ORDER_VERSION } from "../../src/utils/maintenance";
import { computeSafetyScore, SCORE_PERIOD_DAYS } from "../../src/utils/safetyScore";
import type { NotificationSettings, StoredMap, StoredReport, StoredWorkOrder } from "../types";
import { schoolLocationTypes, type RouteContext } from "./context";

/** 저장된 사진 참조인지 (id 형식까지 확인) */
export function readStoredPhoto(value: unknown): StoredPhoto | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string" || !PHOTO_ID_PATTERN.test(v.id)) return null;
  return { id: v.id, name: typeof v.name === "string" ? v.name.slice(0, 120) : null, size: typeof v.size === "number" ? v.size : 0, type: typeof v.type === "string" ? v.type : "image/jpeg" };
}

export function loadFacilityMaps(settings: NotificationSettings): StoredMap[] {
  return normalizeFacilityMaps(settings.facilityMaps, readStoredPhoto);
}

export function loadWorkOrders(settings: NotificationSettings): StoredWorkOrder[] {
  return normalizeWorkOrders(settings.workOrders, readStoredPhoto);
}

/**
 * 이 사진이 학교 지도 도면이나 수리 작업 사진이면 그 학교 id. 아니면 null.
 * /api/photos 가 신고 사진이 아닌 사진의 권한을 정할 때 쓴다.
 */
export function facilityPhotoSchool(settings: NotificationSettings, photoId: string): string | null {
  for (const map of loadFacilityMaps(settings)) {
    for (const building of map.buildings) for (const floor of building.floors) if (floor.plan?.id === photoId) return map.schoolId;
  }
  for (const order of loadWorkOrders(settings)) {
    if (order.beforePhotos.some((photo) => photo.id === photoId) || order.afterPhotos.some((photo) => photo.id === photoId)) return order.schoolId;
  }
  return null;
}

/** 지도와 수리 작업에 딸린 사진 전부 (백업 사진 포함 내려받기 등에서 쓴다) */
export function facilityPhotos(settings: NotificationSettings): StoredPhoto[] {
  const photos: StoredPhoto[] = [];
  for (const map of loadFacilityMaps(settings)) for (const building of map.buildings) for (const floor of building.floors) if (floor.plan) photos.push(floor.plan);
  for (const order of loadWorkOrders(settings)) photos.push(...order.beforePhotos, ...order.afterPhotos);
  return photos;
}

const photoView = (photo: StoredPhoto) => ({ url: `/api/photos/${photo.id}`, name: photo.name, size: photo.size });

/** 화면용 지도 — 도면은 사진 주소로 */
function mapView(map: StoredMap | null, schoolId: string) {
  const source = map ?? { schoolId, buildings: [], updatedAt: null, updatedBy: null, version: FACILITY_MAP_VERSION };
  return {
    ...source,
    buildings: source.buildings.map((building) => ({
      ...building,
      floors: building.floors.map((floor) => ({ ...floor, plan: floor.plan ? photoView(floor.plan) : null })),
    })),
  };
}

function orderView(order: StoredWorkOrder) {
  return { ...order, beforePhotos: order.beforePhotos.map(photoView), afterPhotos: order.afterPhotos.map(photoView) };
}

export function registerFacilityRoutes(ctx: RouteContext) {
  const { app, findSchool, requireStaff, requireReportManager, requirePersonalAccount, historyActor, loadSettings, saveSettings, withSettingsLock, storeSchemaHint, audit } = ctx;

  const mapOf = (schoolId: string) => loadFacilityMaps(loadSettings()).find((map) => map.schoolId === schoolId) ?? null;

  /** 지도·수리 작업을 한 번에 — 운영진 화면이 로그인할 때 한 번, 고친 뒤 한 번 부른다. */
  app.get("/api/staff/facility", (req, res) => {
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const session = requireReportManager(req, res, school.id);
    if (!session) return;
    const settings = loadSettings();
    const map = loadFacilityMaps(settings).find((item) => item.schoolId === school.id) ?? null;
    const orders = loadWorkOrders(settings).filter((order) => order.schoolId === school.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    res.setHeader("Cache-Control", "private, no-store");
    return res.json({
      ok: true,
      map: mapView(map, school.id),
      workOrders: orders.map(orderView),
      // 지도 구조를 고치는 일은 운영진만 한다(교사는 보기·신고 위치 지정만).
      canEditMap: session.role !== "teacher",
      locations: { types: [...schoolLocationTypes(school)], places: school.locations.filter((location) => location.verificationStatus !== "user_entered").map(({ id, type, name, count }) => ({ id, type, name, count: count ?? null })) },
    });
  });

  // ---------------------------------------------------------------------------
  // 학교 지도
  // ---------------------------------------------------------------------------

  /** 건물·층·위치 점 저장 (도면 사진은 따로). 화면을 열었을 때의 updatedAt 을 같이 보내 동시 수정을 막는다. */
  app.put("/api/staff/facility-map", async (req, res) => {
    const session = requireStaff(req, res);
    if (!session) return;
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const catalog = { locationTypes: schoolLocationTypes(school), locationIds: new Set(school.locations.map((location) => location.id)) };
    const parsed = readMapStructure(req.body?.buildings, catalog);
    if (!parsed.ok) return safeError(res, 400, parsed.error);
    const base = typeof req.body?.baseUpdatedAt === "string" ? req.body.baseUpdatedAt : null;
    let outcome: { map: StoredMap; removedPlans: StoredPhoto[] } | "conflict";
    try {
      outcome = await withSettingsLock(async () => {
        const settings = loadSettings();
        const maps = loadFacilityMaps(settings);
        const current = maps.find((map) => map.schoolId === school.id) ?? null;
        if ((current?.updatedAt ?? null) !== base) return "conflict" as const;
        const plans = new Map<string, StoredPhoto>();
        for (const building of current?.buildings ?? []) for (const floor of building.floors) if (floor.plan) plans.set(floor.id, floor.plan);
        const buildings = parsed.buildings.map((building) => ({ ...building, floors: building.floors.map((floor) => ({ ...floor, plan: plans.get(floor.id) ?? null })) }));
        const kept = new Set(buildings.flatMap((building) => building.floors.map((floor) => floor.id)));
        const removedPlans = [...plans.entries()].filter(([floorId]) => !kept.has(floorId)).map(([, plan]) => plan);
        const map: StoredMap = { schoolId: school.id, buildings, updatedAt: new Date().toISOString(), updatedBy: session.name, version: FACILITY_MAP_VERSION };
        await saveSettings({ ...settings, facilityMaps: [...maps.filter((item) => item.schoolId !== school.id), map] });
        return { map, removedPlans };
      });
    } catch (err) {
      return safeError(res, 500, storeSchemaHint, err);
    }
    if (outcome === "conflict") return safeError(res, 409, "그사이 다른 사람이 지도를 고쳤습니다. 지도를 새로 불러온 뒤 다시 고쳐주세요.");
    await ctx.removePhotos(outcome.removedPlans);
    const spots = outcome.map.buildings.reduce((sum, building) => sum + building.floors.reduce((s, floor) => s + floor.spots.length, 0), 0);
    audit(session, "map.update", school.id, `${school.schoolName} · 건물 ${outcome.map.buildings.length}개 · 위치 ${spots}개`);
    return res.json({ ok: true, map: mapView(outcome.map, school.id) });
  });

  /** 층 도면 올리기 (한 장, 있으면 바꾼다). 도면은 그 학교 운영진·교사만 본다. */
  app.post("/api/staff/facility-map/floors/:floorId/plan", async (req, res) => {
    const session = requireStaff(req, res);
    if (!session) return;
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const parsed = ctx.parseIncomingPhotos({ photos: req.body?.photo ? [req.body.photo] : [] });
    if (!parsed.ok) return safeError(res, 400, parsed.error);
    if (parsed.photos.length !== 1) return safeError(res, 400, "도면 사진 한 장을 골라주세요.");
    if (!findFloor(mapOf(school.id), req.params.floorId)) return safeError(res, 404, "층을 찾을 수 없습니다. 지도를 먼저 저장해주세요.");
    let stored: StoredPhoto[];
    try {
      stored = await ctx.uploadPhotos(parsed.photos);
    } catch (err) {
      return safeError(res, 502, "도면을 저장하지 못했습니다. 잠시 후 다시 시도해주세요.", err);
    }
    let outcome: { map: StoredMap; old: StoredPhoto | null } | null;
    try {
      outcome = await withSettingsLock(async () => {
        const settings = loadSettings();
        const maps = loadFacilityMaps(settings);
        const map = maps.find((item) => item.schoolId === school.id) ?? null;
        const found = findFloor(map, req.params.floorId);
        if (!map || !found) return null;
        const old = found.floor.plan;
        found.floor.plan = stored[0];
        map.updatedAt = new Date().toISOString();
        map.updatedBy = session.name;
        await saveSettings({ ...settings, facilityMaps: maps });
        return { map, old };
      });
    } catch (err) {
      await ctx.removePhotos(stored);
      return safeError(res, 500, storeSchemaHint, err);
    }
    if (!outcome) {
      await ctx.removePhotos(stored);
      return safeError(res, 404, "층을 찾을 수 없습니다. 지도를 새로 불러와주세요.");
    }
    if (outcome.old) await ctx.removePhotos([outcome.old]);
    audit(session, "map.plan", school.id, `${school.schoolName} · 도면 올림`);
    return res.status(201).json({ ok: true, map: mapView(outcome.map, school.id) });
  });

  app.delete("/api/staff/facility-map/floors/:floorId/plan", async (req, res) => {
    const session = requireStaff(req, res);
    if (!session) return;
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    let outcome: { map: StoredMap; old: StoredPhoto } | null;
    try {
      outcome = await withSettingsLock(async () => {
        const settings = loadSettings();
        const maps = loadFacilityMaps(settings);
        const map = maps.find((item) => item.schoolId === school.id) ?? null;
        const found = findFloor(map, req.params.floorId);
        if (!map || !found?.floor.plan) return null;
        const old = found.floor.plan;
        found.floor.plan = null;
        map.updatedAt = new Date().toISOString();
        map.updatedBy = session.name;
        await saveSettings({ ...settings, facilityMaps: maps });
        return { map, old };
      });
    } catch (err) {
      return safeError(res, 500, storeSchemaHint, err);
    }
    if (!outcome) return safeError(res, 404, "도면을 찾을 수 없습니다.");
    await ctx.removePhotos([outcome.old]);
    audit(session, "map.plan", school.id, `${school.schoolName} · 도면 지움`);
    return res.json({ ok: true, map: mapView(outcome.map, school.id) });
  });

  /** 신고를 지도 위치에 잇는다 (spotId: null 이면 직접 지정을 지운다 — 그 뒤로는 자동 연결만). */
  app.post("/api/staff/reports/:id/map-spot", async (req, res) => {
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const session = requireReportManager(req, res, school.id);
    if (!session) return;
    const spotId = req.body?.spotId === null ? null : typeof req.body?.spotId === "string" ? req.body.spotId : undefined;
    if (spotId === undefined) return safeError(res, 400, "지도 위치를 골라주세요.");
    const place = spotId ? spotIndex(mapOf(school.id)).get(spotId) : null;
    if (spotId && !place) return safeError(res, 400, "학교 지도에 없는 위치입니다. 지도를 새로 불러온 뒤 다시 골라주세요.");
    let found: StoredReport | null;
    try {
      found = await ctx.withReportsLock(async () => {
        const all = ctx.loadAllReports();
        const report = all.find((item) => item.id === req.params.id && item.schoolId === school.id && !item.deletedAt);
        if (!report) return null;
        if ((report.mapSpotId ?? null) === spotId) return report;
        const now = new Date().toISOString();
        ctx.addHistory(report, { ...historyActor(session), action: "map", to: place ? `지도 위치: ${spotLabel(place)}` : "지도 위치 지정 지움" }, now);
        report.mapSpotId = spotId;
        report.updatedAt = now;
        await ctx.saveReports(all);
        return report;
      });
    } catch (err) {
      return safeError(res, 500, "지도 위치를 저장하지 못했습니다.", err);
    }
    if (!found) return safeError(res, 404, "해당 신고를 찾을 수 없습니다.");
    return res.json({ ok: true, data: { id: found.id, mapSpotId: found.mapSpotId ?? null } });
  });

  // ---------------------------------------------------------------------------
  // 수리 작업
  // ---------------------------------------------------------------------------

  /** 이 학교의 지워지지 않은 신고 id 와 지도 위치 id — 입력 검사에 쓴다 */
  const inputContext = (schoolId: string) => ({
    categories: ISSUE_CATEGORIES as readonly string[],
    spotIds: new Set(spotIndex(mapOf(schoolId)).keys()),
    reportIds: new Set(ctx.loadAllReports().filter((report) => report.schoolId === schoolId && !report.deletedAt).map((report) => report.id)),
  });

  /** 이어진 신고들의 처리 이력에 수리 작업을 남긴다. 실패해도 수리 작업 저장은 되돌리지 않는다(이력은 참고용). */
  async function noteOnReports(ids: string[], text: string, session: NonNullable<ReturnType<typeof requireReportManager>>, schoolId: string) {
    if (ids.length === 0) return;
    await ctx.withReportsLock(async () => {
      const all = ctx.loadAllReports();
      const now = new Date().toISOString();
      let touched = false;
      for (const report of all) {
        if (!ids.includes(report.id) || report.schoolId !== schoolId || report.deletedAt) continue;
        ctx.addHistory(report, { ...historyActor(session), action: "workorder", to: text }, now);
        touched = true;
      }
      if (touched) await ctx.saveReports(all);
    }).catch((err) => console.error("[workorder] 신고 이력 저장 실패:", err instanceof Error ? err.message : err));
  }

  app.post("/api/staff/work-orders", async (req, res) => {
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const session = requireReportManager(req, res, school.id);
    if (!session) return;
    const parsed = readWorkOrderInput(req.body, inputContext(school.id), false);
    if (!parsed.ok) return safeError(res, 400, parsed.error);
    const input = parsed.input;
    let created: StoredWorkOrder | "full";
    try {
      created = await withSettingsLock(async () => {
        const settings = loadSettings();
        const orders = loadWorkOrders(settings);
        if (orders.filter((order) => order.schoolId === school.id).length >= WORK_ORDER_LIMITS.perSchool) return "full" as const;
        const now = new Date().toISOString();
        const order: StoredWorkOrder = {
          id: nextWorkOrderId(orders),
          schoolId: school.id,
          title: input.title as string,
          description: input.description ?? "",
          category: input.category ?? null,
          place: input.place ?? "",
          mapSpotId: input.mapSpotId ?? null,
          reportIds: input.reportIds ?? [],
          assignee: input.assignee ?? null,
          vendor: input.vendor ?? null,
          status: input.status ?? "requested",
          scheduledDate: input.scheduledDate ?? null,
          completedAt: input.status === "done" ? now : null,
          estimatedCost: input.estimatedCost ?? null,
          actualCost: input.actualCost ?? null,
          beforePhotos: [],
          afterPhotos: [],
          history: [{ at: now, by: session.name, action: "create", to: WORK_ORDER_STATUS_LABEL[input.status ?? "requested"] }],
          createdAt: now,
          createdBy: session.name,
          updatedAt: now,
          version: WORK_ORDER_VERSION,
        };
        await saveSettings({ ...settings, workOrders: [order, ...orders] });
        return order;
      });
    } catch (err) {
      return safeError(res, 500, storeSchemaHint, err);
    }
    if (created === "full") return safeError(res, 400, `수리 작업은 학교마다 ${WORK_ORDER_LIMITS.perSchool}건까지 남길 수 있습니다.`);
    await noteOnReports(created.reportIds, `수리 작업 ${created.id} "${created.title}"에 이음`, session, school.id);
    audit(session, "workorder.create", created.id, `${school.schoolName} · ${created.title}`);
    return res.status(201).json({ ok: true, data: orderView(created) });
  });

  /**
   * 수리 작업 고치기. 보낸 칸만 바꾼다. baseUpdatedAt 이 지금과 다르면 409 (그사이 다른 사람이 고침).
   * completeReports: true 와 함께 "완료" 로 바꾸면 이어진 신고들도 처리 완료로 바꾸고 학생에게 알린다.
   */
  app.patch("/api/staff/work-orders/:id", async (req, res) => {
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const session = requireReportManager(req, res, school.id);
    if (!session) return;
    const parsed = readWorkOrderInput(req.body, inputContext(school.id), true);
    if (!parsed.ok) return safeError(res, 400, parsed.error);
    const base = typeof req.body?.baseUpdatedAt === "string" ? req.body.baseUpdatedAt : null;
    let outcome: { order: StoredWorkOrder; changed: string[]; addedReports: string[] } | "missing" | "conflict";
    try {
      outcome = await withSettingsLock(async () => {
        const settings = loadSettings();
        const orders = loadWorkOrders(settings);
        const order = orders.find((item) => item.id === req.params.id && item.schoolId === school.id);
        if (!order) return "missing" as const;
        if (base && base !== order.updatedAt) return "conflict" as const;
        const before = new Set(order.reportIds);
        const changed = applyWorkOrderInput(order, parsed.input, session.name, new Date().toISOString());
        if (changed.length) await saveSettings({ ...settings, workOrders: orders });
        return { order, changed, addedReports: order.reportIds.filter((id) => !before.has(id)) };
      });
    } catch (err) {
      return safeError(res, 500, storeSchemaHint, err);
    }
    if (outcome === "missing") return safeError(res, 404, "수리 작업을 찾을 수 없습니다.");
    if (outcome === "conflict") return safeError(res, 409, "그사이 다른 사람이 이 수리 작업을 고쳤습니다. 새로 불러온 뒤 다시 저장해주세요.");
    const { order, changed, addedReports } = outcome;
    await noteOnReports(addedReports, `수리 작업 ${order.id} "${order.title}"에 이음`, session, school.id);

    // 수리를 마쳤으면 이어진 신고도 처리 완료로 (고른 경우만)
    let completedReports: string[] = [];
    if (req.body?.completeReports === true && order.status === "done" && order.reportIds.length) {
      const notifyList: Array<{ report: StoredReport; from: string }> = [];
      let all: StoredReport[] = [];
      try {
        await ctx.withReportsLock(async () => {
          all = ctx.loadAllReports();
          const now = new Date().toISOString();
          for (const report of all) {
            if (!order.reportIds.includes(report.id) || report.schoolId !== school.id || report.deletedAt || report.moderationStatus === "held" || report.status === "completed") continue;
            const from = report.status;
            ctx.applyStatus(report, "completed", historyActor(session), now);
            ctx.addHistory(report, { ...historyActor(session), action: "workorder", to: `수리 작업 ${order.id} 완료로 처리 완료` }, now);
            report.updatedAt = now;
            notifyList.push({ report, from });
          }
          if (notifyList.length) await ctx.saveReports(all);
        });
      } catch (err) {
        return safeError(res, 500, "수리 작업은 저장했지만 이어진 신고를 처리 완료로 바꾸지 못했습니다.", err);
      }
      if (notifyList.length) ctx.reportsChanged();
      for (const { report, from } of notifyList) ctx.notifyStatusChange(report, all, from);
      completedReports = notifyList.map(({ report }) => report.id);
    }
    if (changed.length) audit(session, "workorder.update", order.id, `${school.schoolName} · ${order.title} · ${changed.join(", ")}${completedReports.length ? ` · 신고 ${completedReports.length}건 처리 완료` : ""}`);
    return res.json({ ok: true, data: orderView(order), completedReports });
  });

  /** 수리 작업 지우기 — 운영진 개인 계정만 (누가 지웠는지 남는다). 사진도 저장소에서 지운다. */
  app.delete("/api/staff/work-orders/:id", async (req, res) => {
    const session = requireStaff(req, res);
    if (!session) return;
    if (!requirePersonalAccount(session, res)) return;
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    let removed: StoredWorkOrder | null = null;
    try {
      await withSettingsLock(async () => {
        const settings = loadSettings();
        const orders = loadWorkOrders(settings);
        removed = orders.find((order) => order.id === req.params.id && order.schoolId === school.id) ?? null;
        if (!removed) return;
        await saveSettings({ ...settings, workOrders: orders.filter((order) => order !== removed) });
      });
    } catch (err) {
      return safeError(res, 500, storeSchemaHint, err);
    }
    const gone = removed as StoredWorkOrder | null;
    if (!gone) return safeError(res, 404, "수리 작업을 찾을 수 없습니다.");
    await ctx.removePhotos([...gone.beforePhotos, ...gone.afterPhotos]);
    audit(session, "workorder.delete", gone.id, `${school.schoolName} · ${gone.title}`);
    return res.json({ ok: true });
  });

  /** 수리 전·후 사진 올리기 (종류마다 4장까지). 학교 운영진·교사만 본다. */
  app.post("/api/staff/work-orders/:id/photos", async (req, res) => {
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const session = requireReportManager(req, res, school.id);
    if (!session) return;
    const kind = req.body?.kind === "before" || req.body?.kind === "after" ? (req.body.kind as "before" | "after") : null;
    if (!kind) return safeError(res, 400, "수리 전 사진인지 수리 후 사진인지 골라주세요.");
    const parsed = ctx.parseIncomingPhotos({ photos: req.body?.photos });
    if (!parsed.ok) return safeError(res, 400, parsed.error);
    if (parsed.photos.length === 0) return safeError(res, 400, "올릴 사진을 골라주세요.");
    const key = kind === "before" ? "beforePhotos" : "afterPhotos";
    const current = loadWorkOrders(loadSettings()).find((order) => order.id === req.params.id && order.schoolId === school.id);
    if (!current) return safeError(res, 404, "수리 작업을 찾을 수 없습니다.");
    if (current[key].length + parsed.photos.length > WORK_ORDER_LIMITS.photos) return safeError(res, 400, `사진은 수리 전·후 각각 ${WORK_ORDER_LIMITS.photos}장까지 올릴 수 있습니다.`);
    let stored: StoredPhoto[];
    try {
      stored = await ctx.uploadPhotos(parsed.photos);
    } catch (err) {
      return safeError(res, 502, "사진을 저장하지 못했습니다. 잠시 후 다시 시도해주세요.", err);
    }
    let outcome: StoredWorkOrder | "missing" | "full";
    try {
      outcome = await withSettingsLock(async () => {
        const settings = loadSettings();
        const orders = loadWorkOrders(settings);
        const order = orders.find((item) => item.id === req.params.id && item.schoolId === school.id);
        if (!order) return "missing" as const;
        if (order[key].length + stored.length > WORK_ORDER_LIMITS.photos) return "full" as const;
        const now = new Date().toISOString();
        order[key] = [...order[key], ...stored];
        order.history = [...order.history, { at: now, by: session.name, action: "photo" as const, to: `수리 ${kind === "before" ? "전" : "후"} 사진 ${stored.length}장 올림` }].slice(-WORK_ORDER_LIMITS.history);
        order.updatedAt = now;
        await saveSettings({ ...settings, workOrders: orders });
        return order;
      });
    } catch (err) {
      await ctx.removePhotos(stored);
      return safeError(res, 500, storeSchemaHint, err);
    }
    if (outcome === "missing" || outcome === "full") {
      await ctx.removePhotos(stored);
      return outcome === "missing" ? safeError(res, 404, "수리 작업을 찾을 수 없습니다.") : safeError(res, 400, `사진은 수리 전·후 각각 ${WORK_ORDER_LIMITS.photos}장까지 올릴 수 있습니다.`);
    }
    return res.status(201).json({ ok: true, data: orderView(outcome) });
  });

  app.delete("/api/staff/work-orders/:id/photos/:month/:file", async (req, res) => {
    const school = findSchool(req.query.schoolId);
    if (!school) return safeError(res, 400, "지원 중인 학교를 선택해주세요.");
    const session = requireReportManager(req, res, school.id);
    if (!session) return;
    const photoId = `${req.params.month}/${req.params.file}`;
    if (!PHOTO_ID_PATTERN.test(photoId)) return safeError(res, 404, "사진을 찾을 수 없습니다.");
    let outcome: { order: StoredWorkOrder; photo: StoredPhoto } | null;
    try {
      outcome = await withSettingsLock(async () => {
        const settings = loadSettings();
        const orders = loadWorkOrders(settings);
        const order = orders.find((item) => item.id === req.params.id && item.schoolId === school.id);
        const photo = order ? [...order.beforePhotos, ...order.afterPhotos].find((item) => item.id === photoId) : undefined;
        if (!order || !photo) return null;
        const now = new Date().toISOString();
        order.beforePhotos = order.beforePhotos.filter((item) => item.id !== photoId);
        order.afterPhotos = order.afterPhotos.filter((item) => item.id !== photoId);
        order.history = [...order.history, { at: now, by: session.name, action: "photo" as const, to: "사진 1장 지움" }].slice(-WORK_ORDER_LIMITS.history);
        order.updatedAt = now;
        await saveSettings({ ...settings, workOrders: orders });
        return { order, photo };
      });
    } catch (err) {
      return safeError(res, 500, storeSchemaHint, err);
    }
    if (!outcome) return safeError(res, 404, "사진을 찾을 수 없습니다.");
    await ctx.removePhotos([outcome.photo]);
    return res.json({ ok: true, data: orderView(outcome.order) });
  });

  // ---------------------------------------------------------------------------
  // 시설 관리 지표 — 모든 학교 (운영진)
  // ---------------------------------------------------------------------------

  /**
   * 학교마다 100점 지표. 학교 화면은 받아 둔 신고로 직접 계산하고, 이 주소는 학교끼리 비교할 때만 쓴다.
   * 숫자만 돌려준다(신고 내용 없음). 신고가 하나도 없는 학교는 빼고 개수만 알려 준다.
   */
  app.get("/api/staff/safety-scores", (req, res) => {
    if (!requireStaff(req, res)) return;
    const periodDays = (SCORE_PERIOD_DAYS as readonly number[]).includes(Number(req.query.periodDays)) ? Number(req.query.periodDays) : 90;
    const reports = ctx.loadAllReports().filter((report) => !report.deletedAt);
    const bySchool = new Map<string, StoredReport[]>();
    for (const report of reports) {
      const key = report.schoolId ?? "";
      const list = bySchool.get(key);
      if (list) list.push(report); else bySchool.set(key, [report]);
    }
    const inspections = ctx.loadInspections();
    const now = Date.now();
    const schools = ctx.loadSchools();
    const rows = schools
      .filter((school) => bySchool.has(school.id) || inspections.some((item) => item.schoolId === school.id))
      .map((school) => {
        const list = (bySchool.get(school.id) ?? []).map((report) => ({ ...report, riskLevel: report.riskAnalysis?.risk_level ?? null }));
        const result = computeSafetyScore(list, inspections.filter((item) => item.schoolId === school.id), { now, periodDays });
        return {
          schoolId: school.id,
          schoolName: school.schoolName,
          reports: list.filter((report) => report.moderationStatus !== "held").length,
          score: result.score,
          grade: result.grade,
          items: result.items.map(({ key, label, score, sample, minSample }) => ({ key, label, score, sample, minSample })),
        };
      })
      .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.reports - a.reports);
    res.setHeader("Cache-Control", "private, no-store");
    return res.json({ ok: true, periodDays, data: rows, schoolsWithoutData: schools.length - rows.length });
  });
}
