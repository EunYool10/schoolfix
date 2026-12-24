/**
 * 학교 지도 — 순수 로직 (서버·화면·테스트가 같이 쓴다)
 *
 * 학교 도면은 학교마다 다르고 공개된 자료도 없다. 그래서 건물·층·위치 점은 운영진이 직접 등록한다.
 * 층마다 도면 사진을 올리면 그 위에 점을 찍고, 사진이 없으면 빈 칸 위에 점을 찍는다.
 * 이 모듈은 학교 구조를 만들어 내지 않는다. 등록된 것만 검사하고 보여 준다.
 *
 * 신고와 위치 점 잇기
 *  - 운영진이 신고 상세에서 고른 위치 점(mapSpotId)이 있으면 그것을 쓴다 ("직접 지정").
 *  - 고르지 않았으면 확실할 때만 자동으로 잇는다 ("자동 연결"). 후보가 둘 이상이면 잇지 않는다.
 */

export const MAP_LIMITS = {
  buildings: 20,
  floorsPerBuilding: 20,
  spotsPerFloor: 80,
  spotsPerSchool: 600,
  name: 40,
  keyword: 20,
  keywords: 6,
} as const;

/** 위치 점 — x·y 는 도면(또는 빈 칸) 왼쪽 위에서 잰 비율 0~1 */
export interface MapSpot {
  id: string;
  name: string;
  x: number;
  y: number;
  /** 학교 장소 유형(교실·화장실 …). 정하지 않았으면 null */
  locationType: string | null;
  /** 학교 세부 장소 목록의 id. 학생이 그 장소를 고른 신고를 이 점에 잇는 데 쓴다 */
  locationId: string | null;
  /** 신고 글에서 이 점을 알아볼 낱말 (예: "2-3", "본관 남자화장실") */
  keywords: string[];
}

export interface MapFloor<Plan> {
  id: string;
  /** "1층", "지하 1층", "옥상" … */
  label: string;
  /** 도면 사진 (없으면 빈 칸) */
  plan: Plan | null;
  spots: MapSpot[];
}

export interface MapBuilding<Plan> {
  id: string;
  name: string;
  floors: MapFloor<Plan>[];
}

export interface FacilityMap<Plan> {
  schoolId: string;
  buildings: MapBuilding<Plan>[];
  updatedAt: string | null;
  updatedBy: string | null;
  /** 저장 형식 버전. 형식이 바뀌면 normalizeFacilityMaps 가 옛 형식을 옮긴다 */
  version: number;
}

export const FACILITY_MAP_VERSION = 1;

const ID_PATTERN = /^[a-z][a-z0-9-]{2,39}$/;

/** 지도 안 id 를 만든다. 서버·화면 모두 쓴다 (형식만 맞으면 서버가 그대로 받는다) */
export function newMapId(prefix: "b" | "f" | "s", random = Math.random): string {
  let tail = "";
  for (let i = 0; i < 10; i++) tail += "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(random() * 36)];
  return `${prefix}-${tail}`;
}

const clean = (value: unknown, max: number): string => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");
const round4 = (value: number) => Math.round(value * 10000) / 10000;
const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

// ---------------------------------------------------------------------------
// 저장된 지도 읽기 (옛 형식·망가진 값 정리)
// ---------------------------------------------------------------------------

/**
 * 저장소에서 읽은 값을 지금 형식으로 맞춘다. 알아볼 수 없는 항목은 버리고 빠진 칸은 기본값으로 채운다.
 * 몇 번을 다시 돌려도 결과가 같다(멱등).
 */
export function normalizeFacilityMaps<Plan>(raw: unknown, readPlan: (value: unknown) => Plan | null): FacilityMap<Plan>[] {
  if (!Array.isArray(raw)) return [];
  const seenSchools = new Set<string>();
  const maps: FacilityMap<Plan>[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const value = item as Record<string, unknown>;
    const schoolId = typeof value.schoolId === "string" ? value.schoolId : "";
    if (!schoolId || seenSchools.has(schoolId)) continue;
    seenSchools.add(schoolId);
    const ids = new Set<string>();
    const takeId = (id: unknown): string | null => {
      if (typeof id !== "string" || !ID_PATTERN.test(id) || ids.has(id)) return null;
      ids.add(id);
      return id;
    };
    const buildings: MapBuilding<Plan>[] = [];
    for (const rawBuilding of Array.isArray(value.buildings) ? value.buildings : []) {
      const b = rawBuilding as Record<string, unknown>;
      const id = takeId(b?.id);
      const name = clean(b?.name, MAP_LIMITS.name);
      if (!id || !name) continue;
      const floors: MapFloor<Plan>[] = [];
      for (const rawFloor of Array.isArray(b.floors) ? b.floors : []) {
        const f = rawFloor as Record<string, unknown>;
        const floorId = takeId(f?.id);
        const label = clean(f?.label, MAP_LIMITS.name);
        if (!floorId || !label) continue;
        const spots: MapSpot[] = [];
        for (const rawSpot of Array.isArray(f.spots) ? f.spots : []) {
          const s = rawSpot as Record<string, unknown>;
          const spotId = takeId(s?.id);
          const spotName = clean(s?.name, MAP_LIMITS.name);
          if (!spotId || !spotName) continue;
          const x = Number(s.x);
          const y = Number(s.y);
          spots.push({
            id: spotId,
            name: spotName,
            x: Number.isFinite(x) ? round4(clamp01(x)) : 0.5,
            y: Number.isFinite(y) ? round4(clamp01(y)) : 0.5,
            locationType: clean(s.locationType, MAP_LIMITS.name) || null,
            locationId: clean(s.locationId, 80) || null,
            keywords: (Array.isArray(s.keywords) ? s.keywords : []).map((k) => clean(k, MAP_LIMITS.keyword)).filter(Boolean).slice(0, MAP_LIMITS.keywords),
          });
        }
        floors.push({ id: floorId, label, plan: readPlan(f.plan), spots: spots.slice(0, MAP_LIMITS.spotsPerFloor) });
      }
      buildings.push({ id, name, floors: floors.slice(0, MAP_LIMITS.floorsPerBuilding) });
    }
    maps.push({
      schoolId,
      buildings: buildings.slice(0, MAP_LIMITS.buildings),
      updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : null,
      updatedBy: typeof value.updatedBy === "string" ? value.updatedBy : null,
      version: FACILITY_MAP_VERSION,
    });
  }
  return maps;
}

// ---------------------------------------------------------------------------
// 운영진이 보낸 지도 검사
// ---------------------------------------------------------------------------

export interface MapCatalog {
  /** 학교 장소 유형 */
  locationTypes: Set<string>;
  /** 학교 세부 장소 id */
  locationIds: Set<string>;
}

export type MapStructure = Array<MapBuilding<null>>;

/**
 * 화면이 보낸 건물·층·위치 점을 검사한다. 맞으면 정리한 구조를, 틀리면 이유를 돌려준다.
 * 도면 사진(plan)은 여기서 받지 않는다 — 서버가 같은 id 의 층에서 옮겨 붙인다.
 */
export function readMapStructure(input: unknown, catalog: MapCatalog, makeId: (prefix: "b" | "f" | "s") => string = (p) => newMapId(p)): { ok: true; buildings: MapStructure } | { ok: false; error: string } {
  if (!Array.isArray(input)) return { ok: false, error: "건물 목록 형식이 올바르지 않습니다." };
  if (input.length > MAP_LIMITS.buildings) return { ok: false, error: `건물은 ${MAP_LIMITS.buildings}개까지 등록할 수 있습니다.` };
  const ids = new Set<string>();
  const useId = (value: unknown, prefix: "b" | "f" | "s"): string => {
    let id = typeof value === "string" && ID_PATTERN.test(value) && !ids.has(value) ? value : "";
    while (!id || ids.has(id)) id = makeId(prefix);
    ids.add(id);
    return id;
  };
  const buildingNames = new Set<string>();
  let spotTotal = 0;
  const buildings: MapStructure = [];
  for (const rawBuilding of input) {
    if (!rawBuilding || typeof rawBuilding !== "object") return { ok: false, error: "건물 형식이 올바르지 않습니다." };
    const b = rawBuilding as Record<string, unknown>;
    const name = clean(b.name, MAP_LIMITS.name + 1);
    if (!name) return { ok: false, error: "건물 이름을 적어주세요." };
    if (name.length > MAP_LIMITS.name) return { ok: false, error: `건물 이름은 ${MAP_LIMITS.name}자까지 적을 수 있습니다.` };
    if (buildingNames.has(name)) return { ok: false, error: `건물 이름 "${name}"이(가) 두 번 있습니다.` };
    buildingNames.add(name);
    const rawFloors = Array.isArray(b.floors) ? b.floors : [];
    if (rawFloors.length > MAP_LIMITS.floorsPerBuilding) return { ok: false, error: `${name}: 층은 ${MAP_LIMITS.floorsPerBuilding}개까지 등록할 수 있습니다.` };
    const floorLabels = new Set<string>();
    const floors: MapFloor<null>[] = [];
    for (const rawFloor of rawFloors) {
      const f = (rawFloor ?? {}) as Record<string, unknown>;
      const label = clean(f.label, MAP_LIMITS.name + 1);
      if (!label) return { ok: false, error: `${name}: 층 이름을 적어주세요.` };
      if (label.length > MAP_LIMITS.name) return { ok: false, error: `${name}: 층 이름은 ${MAP_LIMITS.name}자까지 적을 수 있습니다.` };
      if (floorLabels.has(label)) return { ok: false, error: `${name}: "${label}"이(가) 두 번 있습니다.` };
      floorLabels.add(label);
      const rawSpots = Array.isArray(f.spots) ? f.spots : [];
      if (rawSpots.length > MAP_LIMITS.spotsPerFloor) return { ok: false, error: `${name} ${label}: 위치는 층마다 ${MAP_LIMITS.spotsPerFloor}개까지 찍을 수 있습니다.` };
      const spotNames = new Set<string>();
      const spots: MapSpot[] = [];
      for (const rawSpot of rawSpots) {
        const s = (rawSpot ?? {}) as Record<string, unknown>;
        const spotName = clean(s.name, MAP_LIMITS.name + 1);
        if (!spotName) return { ok: false, error: `${name} ${label}: 위치 이름을 적어주세요.` };
        if (spotName.length > MAP_LIMITS.name) return { ok: false, error: `${name} ${label}: 위치 이름은 ${MAP_LIMITS.name}자까지 적을 수 있습니다.` };
        if (spotNames.has(spotName)) return { ok: false, error: `${name} ${label}: 위치 "${spotName}"이(가) 두 번 있습니다.` };
        spotNames.add(spotName);
        const x = Number(s.x);
        const y = Number(s.y);
        if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) return { ok: false, error: `${name} ${label}: "${spotName}" 위치가 지도 밖에 있습니다.` };
        const locationType = clean(s.locationType, MAP_LIMITS.name) || null;
        if (locationType && !catalog.locationTypes.has(locationType)) return { ok: false, error: `"${spotName}": 학교 장소 목록에 있는 장소 유형을 골라주세요.` };
        const locationId = clean(s.locationId, 80) || null;
        if (locationId && !catalog.locationIds.has(locationId)) return { ok: false, error: `"${spotName}": 학교 세부 장소 목록에 있는 장소를 골라주세요.` };
        const keywords = (Array.isArray(s.keywords) ? s.keywords : []).map((k) => clean(k, MAP_LIMITS.keyword + 1)).filter(Boolean);
        if (keywords.length > MAP_LIMITS.keywords) return { ok: false, error: `"${spotName}": 알아볼 낱말은 ${MAP_LIMITS.keywords}개까지 적을 수 있습니다.` };
        if (keywords.some((k) => k.length > MAP_LIMITS.keyword)) return { ok: false, error: `"${spotName}": 알아볼 낱말은 ${MAP_LIMITS.keyword}자까지 적을 수 있습니다.` };
        spots.push({ id: useId(s.id, "s"), name: spotName, x: round4(x), y: round4(y), locationType, locationId, keywords: [...new Set(keywords)] });
      }
      spotTotal += spots.length;
      floors.push({ id: useId(f.id, "f"), label, plan: null, spots });
    }
    buildings.push({ id: useId(b.id, "b"), name, floors });
  }
  if (spotTotal > MAP_LIMITS.spotsPerSchool) return { ok: false, error: `위치는 학교마다 ${MAP_LIMITS.spotsPerSchool}개까지 찍을 수 있습니다.` };
  return { ok: true, buildings };
}

// ---------------------------------------------------------------------------
// 찾기
// ---------------------------------------------------------------------------

export interface SpotPlace<Plan = unknown> {
  spot: MapSpot;
  floor: MapFloor<Plan>;
  building: MapBuilding<Plan>;
}

export function spotIndex<Plan>(map: FacilityMap<Plan> | null | undefined): Map<string, SpotPlace<Plan>> {
  const index = new Map<string, SpotPlace<Plan>>();
  for (const building of map?.buildings ?? []) {
    for (const floor of building.floors) {
      for (const spot of floor.spots) index.set(spot.id, { spot, floor, building });
    }
  }
  return index;
}

export function findFloor<Plan>(map: FacilityMap<Plan> | null | undefined, floorId: string): { floor: MapFloor<Plan>; building: MapBuilding<Plan> } | null {
  for (const building of map?.buildings ?? []) {
    const floor = building.floors.find((item) => item.id === floorId);
    if (floor) return { floor, building };
  }
  return null;
}

/** "본관 · 3층 · 2-3 교실" */
export function spotLabel(place: SpotPlace<unknown> | null | undefined): string {
  return place ? `${place.building.name} · ${place.floor.label} · ${place.spot.name}` : "";
}

/** 비교용 글 — 소문자, 띄어쓰기·기호를 뺀다 */
export function compactText(value: string | null | undefined): string {
  return (value ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

/** "3층" "3F" "3" → "3", "지하 1층" "B1" → "b1". 알아볼 수 없으면 null */
export function floorKey(value: string | null | undefined): string | null {
  const text = (value ?? "").toLowerCase().replace(/\s+/g, "");
  if (!text) return null;
  const basement = /^(?:지하|b)(\d{1,2})(?:층|f)?$/.exec(text);
  if (basement) return `b${Number(basement[1])}`;
  const above = /^(\d{1,2})(?:층|f)?$/.exec(text);
  if (above) return String(Number(above[1]));
  return null;
}

/** 신고에서 장소를 알려 주는 칸들 */
export interface PlaceReport {
  id: string;
  mapSpotId?: string | null;
  locationType?: string | null;
  location: string;
  locationId?: string | null;
  locationDetail?: string | null;
  buildingName?: string | null;
  floor?: string | null;
  department?: string | null;
  grade?: string | null;
  className?: string | null;
  roomName?: string | null;
}

/** 신고의 장소 글 — 화면·작업 요청서와 같은 순서 ("화장실 · 남자 · 본관 · 2층") */
export function placeTextOf(report: PlaceReport): string {
  return [report.locationType || report.location, report.locationDetail, report.buildingName, report.floor, report.department, report.grade ? `${report.grade}학년` : null, report.className, report.roomName].filter(Boolean).join(" · ");
}

export interface SpotMatch {
  spotId: string;
  /** manual: 운영진이 직접 지정 · auto: 장소 정보가 이 점 하나에만 맞아 자동으로 이음 */
  how: "manual" | "auto";
  /** 자동 연결 근거 (화면에 그대로 보여 준다) */
  reason: string;
}

/**
 * 신고가 어느 위치 점에 해당하는지. 직접 지정이 먼저이고, 없으면 확실할 때만 자동으로 잇는다.
 *  1) 위치 점 이름이나 알아볼 낱말이 신고의 세부 위치 글에 들어 있고 (건물·층을 적었으면 그것도 맞고)
 *     그런 점이 하나뿐이면 → 자동 연결. 여럿이면 가장 긴 낱말로 맞은 점이 하나일 때만.
 *  2) 1)이 하나도 없으면, 학생이 고른 세부 장소(locationId)가 같은 점이 하나뿐일 때만 자동 연결.
 */
export function matchSpot<Plan>(report: PlaceReport, map: FacilityMap<Plan> | null | undefined, index = spotIndex(map)): SpotMatch | null {
  if (!map) return null;
  if (report.mapSpotId && index.has(report.mapSpotId)) return { spotId: report.mapSpotId, how: "manual", reason: "운영진이 직접 지정" };
  const detail = compactText([report.locationDetail, report.className, report.roomName].filter(Boolean).join(" "));
  const building = compactText(report.buildingName);
  const floor = floorKey(report.floor);
  const type = report.locationType || report.location;
  const fits = (place: SpotPlace<Plan>) => {
    if (place.spot.locationType && type && place.spot.locationType !== type) return false;
    if (building && !compactText(place.building.name).includes(building) && !building.includes(compactText(place.building.name))) return false;
    if (floor && floorKey(place.floor.label) !== null && floorKey(place.floor.label) !== floor) return false;
    return true;
  };
  if (detail) {
    const hits: Array<{ place: SpotPlace<Plan>; term: string }> = [];
    for (const place of index.values()) {
      if (!fits(place)) continue;
      const terms = [place.spot.name, ...place.spot.keywords].map(compactText).filter((term) => term.length >= 2);
      const best = terms.filter((term) => detail.includes(term)).sort((a, b) => b.length - a.length)[0];
      if (best) hits.push({ place, term: best });
    }
    if (hits.length === 1) return { spotId: hits[0].place.spot.id, how: "auto", reason: `신고의 세부 위치에 "${hits[0].place.spot.name}"이(가) 들어 있음` };
    if (hits.length > 1) {
      hits.sort((a, b) => b.term.length - a.term.length);
      if (hits[0].term.length > hits[1].term.length) return { spotId: hits[0].place.spot.id, how: "auto", reason: `신고의 세부 위치에 "${hits[0].place.spot.name}"이(가) 들어 있음` };
      return null;
    }
  }
  if (report.locationId) {
    const same = [...index.values()].filter((place) => place.spot.locationId === report.locationId && fits(place));
    if (same.length === 1) return { spotId: same[0].spot.id, how: "auto", reason: "학생이 고른 세부 장소와 이 위치의 장소가 같음" };
  }
  return null;
}

// ---------------------------------------------------------------------------
// 위치 점마다 신고 세기
// ---------------------------------------------------------------------------

export interface SpotReport extends PlaceReport {
  status: string;
  moderationStatus?: string | null;
  riskLevel?: string | null;
  createdAt: string;
}

export interface SpotSummary {
  spotId: string;
  total: number;
  open: number;
  /** 처리 안 된 긴급·높음 */
  severeOpen: number;
  overdueOpen: number;
  lastAt: string | null;
  reportIds: string[];
  autoLinked: number;
}

/**
 * 위치 점마다 신고 수. overdue 는 처리 기한이 지났는지 알려 주는 함수(sla.ts)를 넘긴다.
 * 공개 보류 신고는 세지 않는다.
 */
export function summarizeSpots<Plan, R extends SpotReport>(reports: R[], map: FacilityMap<Plan> | null | undefined, overdue: (report: R) => boolean): { bySpot: Map<string, SpotSummary>; unlinked: R[]; matches: Map<string, SpotMatch> } {
  const index = spotIndex(map);
  const bySpot = new Map<string, SpotSummary>();
  const matches = new Map<string, SpotMatch>();
  const unlinked: R[] = [];
  for (const report of reports) {
    if (report.moderationStatus === "held") continue;
    const match = matchSpot(report, map, index);
    if (!match) { unlinked.push(report); continue; }
    matches.set(report.id, match);
    const entry = bySpot.get(match.spotId) ?? { spotId: match.spotId, total: 0, open: 0, severeOpen: 0, overdueOpen: 0, lastAt: null, reportIds: [], autoLinked: 0 };
    entry.total += 1;
    entry.reportIds.push(report.id);
    if (match.how === "auto") entry.autoLinked += 1;
    if (report.status !== "completed") {
      entry.open += 1;
      if (report.riskLevel === "긴급" || report.riskLevel === "높음") entry.severeOpen += 1;
      if (overdue(report)) entry.overdueOpen += 1;
    }
    if (!entry.lastAt || report.createdAt > entry.lastAt) entry.lastAt = report.createdAt;
    bySpot.set(match.spotId, entry);
  }
  return { bySpot, unlinked, matches };
}

/** 지도에서 점 색을 정하는 상태 — urgent: 처리 안 된 긴급·높음 또는 기한 초과 · open: 처리 중 · done: 처리 완료만 · none: 신고 없음 */
export function spotTone(summary: SpotSummary | undefined): "urgent" | "open" | "done" | "none" {
  if (!summary || summary.total === 0) return "none";
  if (summary.severeOpen > 0 || summary.overdueOpen > 0) return "urgent";
  if (summary.open > 0) return "open";
  return "done";
}
