/**
 * 시설 관리 기능 검증 — 실행: npm run test:facility
 *
 *  1) 학교 지도 (facilityMap.ts): 저장된 지도 정리, 운영진이 보낸 지도 검사, 신고 ↔ 위치 점 연결, 위치마다 세기
 *  2) 수리 작업 (maintenance.ts): 입력 검사, 작업 번호, 바뀐 값과 이력, 저장된 작업 정리, 비용 합계, 수리 이력·재고장
 *  3) 시설 분석 (facilityInsights.ts): 다음 고장 예상, 자주 고장 나는 곳·패턴·점검 추천, 비슷한 지난 신고
 *  4) 관리 지표 (safetyScore.ts): 다섯 항목 점수, 기록이 모자라면 점수를 정하지 않음
 *  5) 현황 (dashboard.ts): 합계, 먼저 볼 신고, 건물·장소·종류·담당자별, 최근 활동, 주별
 *  6) 수리 작업 요청서 (workOrder.ts): 학교만 보기 신고는 제목·장소를 싣지 않음
 */

import {
  FACILITY_MAP_VERSION,
  floorKey,
  matchSpot,
  normalizeFacilityMaps,
  readMapStructure,
  spotTone,
  summarizeSpots,
  type FacilityMap,
  type MapSpot,
} from "../src/utils/facilityMap";
import {
  applyWorkOrderInput,
  costSummary,
  nextWorkOrderId,
  normalizeWorkOrders,
  readWorkOrderInput,
  repairTimeline,
  type WorkOrder,
} from "../src/utils/maintenance";
import { analyzeFacilities, comparePastReports, predictNext, type InsightReport } from "../src/utils/facilityInsights";
import { computeSafetyScore, gradeOf, type ScoreInspection, type ScoreReport } from "../src/utils/safetyScore";
import { buildDashboard, formatDuration, weekStartOf, type DashboardReport } from "../src/utils/dashboard";
import { buildRepairOrderHtml } from "../src/utils/workOrder";

let passed = 0;
let failed = 0;
const failures: string[] = [];

function check(name: string, condition: boolean, detail = "") {
  if (condition) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    failures.push(`${name} ${detail}`);
    console.log(`  ✗ ${name} ${detail}`);
  }
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-24T03:00:00.000Z"); // 한국 시간 12월 24일 낮 12시 (목요일)
const iso = (ms: number) => new Date(ms).toISOString();
const json = (value: unknown) => JSON.stringify(value);

const spot = (id: string, name: string, locationType: string | null, locationId: string | null, keywords: string[]): MapSpot => ({ id, name, x: 0.5, y: 0.5, locationType, locationId, keywords });

const MAP: FacilityMap<null> = {
  schoolId: "s1",
  updatedAt: null,
  updatedBy: null,
  version: FACILITY_MAP_VERSION,
  buildings: [
    {
      id: "b-main",
      name: "본관",
      floors: [
        { id: "f-main-1", label: "1층", plan: null, spots: [spot("s-toilet-1", "1층 남자 화장실", "화장실", "loc-toilet-m", ["남자 화장실"]), spot("s-water-1", "정수기", null, null, [])] },
        { id: "f-main-2", label: "2층", plan: null, spots: [spot("s-room-23", "2-3 교실", "교실", null, ["2학년 3반"]), spot("s-toilet-2", "2층 남자 화장실", "화장실", "loc-toilet-m", []), spot("s-water-2", "정수기", null, null, [])] },
      ],
    },
    { id: "b-annex", name: "별관", floors: [{ id: "f-annex-1", label: "1층", plan: null, spots: [spot("s-annex-lab", "과학실", "특별실", "loc-lab", [])] }] },
  ],
};

// ---------------------------------------------------------------------------
console.log("\n=== 1) 학교 지도 ===\n");
// ---------------------------------------------------------------------------
{
  const readPlan = (value: unknown) => (value && typeof value === "object" && typeof (value as { url?: unknown }).url === "string" ? { url: (value as { url: string }).url } : null);
  const raw = [
    {
      schoolId: "s1",
      updatedAt: "2026-12-01T00:00:00.000Z",
      updatedBy: "ops",
      buildings: [
        {
          id: "b-main",
          name: "  본관  ",
          floors: [
            {
              id: "f-main-1",
              label: "1층",
              plan: { url: "/api/photos/2026-12/plan.png" },
              spots: [
                { id: "s-a-1", name: "가", x: 1.5, y: -0.2, keywords: ["a", "b", "c", "d", "e", "f", "g"] },
                { id: "s-a-1", name: "같은 id", x: 0.1, y: 0.1 },
                { id: "s-b-1", name: "나", x: "abc", y: 0.123456 },
                { id: "s-c-1", name: "", x: 0.1, y: 0.1 },
              ],
            },
          ],
        },
        { id: "X", name: "잘못된 id" },
      ],
    },
    { schoolId: "s1", buildings: [] },
    { schoolId: "", buildings: [] },
    null,
    "글",
  ];
  const maps = normalizeFacilityMaps(raw, readPlan);
  check("저장된 지도: 학교마다 하나, 알아볼 수 없는 항목은 버림", maps.length === 1 && maps[0].buildings.length === 1, json(maps));
  const floor = maps[0]?.buildings[0]?.floors[0];
  check("저장된 지도: 같은 id·이름 없는 위치 점은 버림", floor?.spots.length === 2, json(floor?.spots));
  check("저장된 지도: 지도 밖 좌표는 0~1로, 숫자가 아니면 가운데로", floor?.spots[0].x === 1 && floor?.spots[0].y === 0 && floor?.spots[1].x === 0.5 && floor?.spots[1].y === 0.1235, json(floor?.spots));
  check("저장된 지도: 알아볼 낱말은 6개까지", floor?.spots[0].keywords.length === 6);
  check("저장된 지도: 이름 앞뒤 빈칸 정리, 도면은 readPlan 으로", maps[0]?.buildings[0].name === "본관" && floor?.plan?.url === "/api/photos/2026-12/plan.png");
  check("저장된 지도: 다시 돌려도 결과가 같음", json(normalizeFacilityMaps(maps, readPlan)) === json(maps));
  check("저장된 지도: 배열이 아니면 빈 목록", normalizeFacilityMaps({ schoolId: "s1" }, readPlan).length === 0);

  const catalog = { locationTypes: new Set(["교실", "화장실"]), locationIds: new Set(["loc-toilet-m"]) };
  let n = 0;
  const makeId = (prefix: "b" | "f" | "s") => `${prefix}-new${++n}`;
  const good = readMapStructure([
    {
      id: "b-main",
      name: " 본관 ",
      floors: [
        {
          id: "f-main-1",
          label: "1층",
          plan: { url: "/api/photos/2026-12/x.png" },
          spots: [
            { id: "s-room-11", name: "1-1 교실", x: 0.123456, y: 0.5, locationType: "교실", keywords: ["1학년 1반", "1학년 1반", ""] },
            { id: "BAD ID", name: "화장실", x: 0, y: 1, locationType: "화장실", locationId: "loc-toilet-m" },
          ],
        },
        { id: "f-main-1", label: "2층", spots: [] },
      ],
    },
    { name: "별관", floors: [] },
  ], catalog, makeId);
  if (!good.ok) {
    check("지도 저장: 올바른 지도는 받음", false, good.error);
  } else {
    const [main, annex] = good.buildings;
    check("지도 저장: 올바른 지도는 받음", good.buildings.length === 2);
    check("지도 저장: 이름 정리, 좌표는 소수 넷째 자리까지", main.name === "본관" && main.floors[0].spots[0].x === 0.1235);
    check("지도 저장: 알아볼 낱말 중복·빈칸 정리", json(main.floors[0].spots[0].keywords) === json(["1학년 1반"]));
    check("지도 저장: 형식이 틀린 id·겹친 id·없는 id는 새로 만듦", main.floors[0].spots[0].id === "s-room-11" && main.floors[0].spots[1].id === "s-new1" && main.floors[0].id === "f-main-1" && main.floors[1].id === "f-new2" && main.id === "b-main" && annex.id === "b-new3", json(good.buildings));
    check("지도 저장: 도면은 받지 않음 (서버가 옮겨 붙임)", main.floors.every((f) => f.plan === null));
  }
  const errorOf = (input: unknown) => {
    const result = readMapStructure(input, catalog, makeId);
    return result.ok ? "" : result.error;
  };
  check("지도 저장: 배열이 아니면 거절", errorOf("x").includes("형식"));
  check("지도 저장: 건물 이름이 없으면 거절", errorOf([{ name: " ", floors: [] }]).includes("건물 이름"));
  check("지도 저장: 같은 건물 이름 두 번이면 거절", errorOf([{ name: "본관" }, { name: "본관" }]).includes("두 번"));
  check("지도 저장: 같은 층 이름 두 번이면 거절", errorOf([{ name: "본관", floors: [{ label: "1층" }, { label: "1층" }] }]).includes("두 번"));
  check("지도 저장: 건물은 20개까지", errorOf(Array.from({ length: 21 }, (_, i) => ({ name: `건물${i}` }))).includes("20개"));
  const withSpot = (extra: Record<string, unknown>) => [{ name: "본관", floors: [{ label: "1층", spots: [{ name: "가", x: 0.5, y: 0.5, ...extra }] }] }];
  check("지도 저장: 지도 밖 좌표는 거절", errorOf(withSpot({ x: 1.2 })).includes("지도 밖"));
  check("지도 저장: 학교 목록에 없는 장소 유형은 거절", errorOf(withSpot({ locationType: "운동장" })).includes("장소 유형"));
  check("지도 저장: 학교 목록에 없는 세부 장소는 거절", errorOf(withSpot({ locationId: "loc-unknown" })).includes("세부 장소"));
  check("지도 저장: 알아볼 낱말은 6개까지", errorOf(withSpot({ keywords: ["가1", "가2", "가3", "가4", "가5", "가6", "가7"] })).includes("6개"));

  check("층 열쇠: 3층·3F·3 → 3, 지하 1층·B2 → b1·b2, 옥상 → 없음", floorKey("3층") === "3" && floorKey("3F") === "3" && floorKey(" 3 ") === "3" && floorKey("지하 1층") === "b1" && floorKey("B2") === "b2" && floorKey("옥상") === null);

  const base = { id: "r", location: "교실", locationType: "교실" };
  const manual = matchSpot({ ...base, mapSpotId: "s-room-23" }, MAP);
  check("위치 연결: 직접 지정이 먼저", manual?.spotId === "s-room-23" && manual.how === "manual");
  const gone = matchSpot({ ...base, mapSpotId: "s-gone-1", locationDetail: "2학년 3반" }, MAP);
  check("위치 연결: 지도에서 지워진 직접 지정은 무시하고 자동 연결", gone?.spotId === "s-room-23" && gone.how === "auto");
  const byKeyword = matchSpot({ ...base, locationDetail: "2학년 3반 뒤쪽" }, MAP);
  check("위치 연결: 알아볼 낱말이 세부 위치에 있으면 자동 연결 (근거 포함)", byKeyword?.spotId === "s-room-23" && byKeyword.reason.includes("2-3 교실"), json(byKeyword));
  check("위치 연결: 장소 유형이 다르면 잇지 않음", matchSpot({ id: "r", location: "화장실", locationType: "화장실", locationDetail: "2-3 교실 옆" }, MAP) === null);
  const longest = matchSpot({ id: "r", location: "화장실", locationType: "화장실", locationDetail: "2층 남자 화장실 세면대" }, MAP);
  check("위치 연결: 여러 점이 맞으면 더 긴 낱말로 맞은 점", longest?.spotId === "s-toilet-2", json(longest));
  check("위치 연결: 같은 길이로 두 점이 맞으면 잇지 않음", matchSpot({ id: "r", location: "복도", locationType: "복도", locationDetail: "정수기 물이 안 나와요" }, MAP) === null);
  check("위치 연결: 층을 적었으면 그 층 점만", matchSpot({ id: "r", location: "복도", locationType: "복도", locationDetail: "정수기 물이 안 나와요", floor: "1층" }, MAP)?.spotId === "s-water-1");
  check("위치 연결: 건물을 적었으면 그 건물 점만", matchSpot({ id: "r", location: "특별실", locationType: "특별실", locationDetail: "과학실 실험대", buildingName: "별관" }, MAP)?.spotId === "s-annex-lab" && matchSpot({ id: "r", location: "특별실", locationType: "특별실", locationDetail: "과학실 실험대", buildingName: "본관" }, MAP) === null);
  const byLocationId = matchSpot({ id: "r", location: "화장실", locationType: "화장실", locationId: "loc-toilet-m", floor: "2층" }, MAP);
  check("위치 연결: 세부 장소가 같은 점이 하나면 자동 연결", byLocationId?.spotId === "s-toilet-2" && byLocationId.reason.includes("세부 장소"), json(byLocationId));
  check("위치 연결: 세부 장소가 같은 점이 여럿이면 잇지 않음", matchSpot({ id: "r", location: "화장실", locationType: "화장실", locationId: "loc-toilet-m" }, MAP) === null);
  check("위치 연결: 지도가 없으면 잇지 않음", matchSpot({ ...base, mapSpotId: "s-room-23" }, null) === null);

  const reports = [
    { id: "r1", location: "교실", locationType: "교실", mapSpotId: "s-room-23", status: "pending", riskLevel: "높음", createdAt: "2026-12-01T00:00:00.000Z" },
    { id: "r2", location: "교실", locationType: "교실", locationDetail: "2학년 3반", status: "completed", riskLevel: "중간", createdAt: "2026-12-05T00:00:00.000Z" },
    { id: "r3", location: "화장실", locationType: "화장실", locationDetail: "2층 남자 화장실", floor: "2층", status: "reviewing", riskLevel: "낮음", createdAt: "2026-12-03T00:00:00.000Z" },
    { id: "r4", location: "교실", locationType: "교실", mapSpotId: "s-room-23", status: "pending", moderationStatus: "held", riskLevel: "긴급", createdAt: "2026-12-06T00:00:00.000Z" },
    { id: "r5", location: "운동장", locationType: "운동장", locationDetail: "골대", status: "pending", createdAt: "2026-12-02T00:00:00.000Z" },
  ];
  const summary = summarizeSpots(reports, MAP, (r) => r.id === "r3");
  const room = summary.bySpot.get("s-room-23");
  const toilet = summary.bySpot.get("s-toilet-2");
  check("위치마다 세기: 공개 보류 신고는 세지 않음", room?.total === 2 && json(room?.reportIds) === json(["r1", "r2"]), json(room));
  check("위치마다 세기: 처리 중·긴급/높음·자동 연결·마지막 신고", room?.open === 1 && room.severeOpen === 1 && room.autoLinked === 1 && room.lastAt === "2026-12-05T00:00:00.000Z", json(room));
  check("위치마다 세기: 기한 초과", toilet?.overdueOpen === 1 && toilet.severeOpen === 0);
  check("위치마다 세기: 잇지 못한 신고 목록", summary.unlinked.length === 1 && summary.unlinked[0].id === "r5");
  check("점 색: 긴급·높음 또는 기한 초과 → urgent", spotTone(room) === "urgent" && spotTone(toilet) === "urgent");
  const tone = (open: number) => spotTone({ spotId: "s", total: 2, open, severeOpen: 0, overdueOpen: 0, lastAt: null, reportIds: [], autoLinked: 0 });
  check("점 색: 처리 중 → open, 완료만 → done, 신고 없음 → none", tone(1) === "open" && tone(0) === "done" && spotTone(undefined) === "none");
}

// ---------------------------------------------------------------------------
console.log("\n=== 2) 수리 작업 ===\n");
// ---------------------------------------------------------------------------
function makeOrder(over: Partial<WorkOrder<null>>): WorkOrder<null> {
  return {
    id: "WO-20261201-01", schoolId: "s1", title: "작업", description: "", category: "시설 고장", place: "", mapSpotId: null, reportIds: [],
    assignee: null, vendor: null, status: "requested", scheduledDate: null, completedAt: null, estimatedCost: null, actualCost: null,
    beforePhotos: [], afterPhotos: [], history: [], createdAt: "2026-12-01T00:00:00.000Z", createdBy: "ops", updatedAt: "2026-12-01T00:00:00.000Z", version: 1,
    ...over,
  };
}
{
  const ctx = { categories: ["시설 고장", "안전 위험", "위생 문제", "기타"], spotIds: new Set(["s-room-23"]), reportIds: new Set(["REP-1", "REP-2"]) };
  const errorOf = (body: unknown, partial = false) => {
    const result = readWorkOrderInput(body, ctx, partial);
    return result.ok ? "" : result.error;
  };
  const created = readWorkOrderInput({ title: "  배관 교체 ", estimatedCost: "120,000원", actualCost: "", reportIds: ["REP-1", "REP-1", "REP-2"], assignee: "", mapSpotId: "s-room-23", scheduledDate: "2026-12-30", status: "scheduled" }, ctx, false);
  check("수리 작업 입력: 비용 쉼표·원, 신고 중복, 빈 담당자 정리", created.ok && created.input.title === "배관 교체" && created.input.estimatedCost === 120000 && created.input.actualCost === null && json(created.input.reportIds) === json(["REP-1", "REP-2"]) && created.input.assignee === null, json(created));
  check("수리 작업 입력: 보내지 않은 칸은 넣지 않음", created.ok && !("description" in created.input) && !("vendor" in created.input));
  check("수리 작업 입력: 만들 때 이름이 없으면 거절", errorOf({}).includes("이름"));
  check("수리 작업 입력: 이름 한 글자는 거절", errorOf({ title: "가" }).includes("이름"));
  check("수리 작업 입력: 고칠 때는 이름 없이도 받음", readWorkOrderInput({ assignee: "박 주무관" }, ctx, true).ok);
  check("수리 작업 입력: 목록에 없는 문제 종류는 거절", errorOf({ title: "작업", category: "누수" }).includes("문제 종류"));
  check("수리 작업 입력: 지도에 없는 위치는 거절", errorOf({ title: "작업", mapSpotId: "s-gone-1" }).includes("지도"));
  check("수리 작업 입력: 다른 학교 신고는 거절", errorOf({ title: "작업", reportIds: ["REP-OTHER"] }).includes("REP-OTHER"));
  check("수리 작업 입력: 신고는 20건까지", errorOf({ title: "작업", reportIds: Array.from({ length: 21 }, (_, i) => `REP-${i}`) }).includes("20건"));
  check("수리 작업 입력: 신고 목록 형식이 틀리면 거절", errorOf({ title: "작업", reportIds: [1] }).includes("형식"));
  check("수리 작업 입력: 없는 상태는 거절", errorOf({ title: "작업", status: "lost" }).includes("상태"));
  check("수리 작업 입력: 없는 날짜는 거절", errorOf({ title: "작업", scheduledDate: "2026-02-30" }).includes("예정일"));
  check("수리 작업 입력: 음수·100억 넘는 비용은 거절", errorOf({ title: "작업", estimatedCost: -5 }).includes("예상") && errorOf({ title: "작업", actualCost: 10_000_000_001 }).includes("실제"));

  const morning = Date.parse("2026-12-23T16:00:00.000Z"); // 한국 시간 12월 24일 새벽 1시
  check("작업 번호: 한국 날짜 + 그날 다음 번호", nextWorkOrderId([{ id: "WO-20261224-01" }, { id: "WO-20261224-03" }, { id: "WO-20261223-09" }, { id: "기타" }], morning) === "WO-20261224-04");
  check("작업 번호: 그날 첫 작업은 01", nextWorkOrderId([], morning) === "WO-20261224-01");

  const order = makeOrder({ reportIds: ["REP-1"] });
  const at = "2026-12-24T03:00:00.000Z";
  const changed = applyWorkOrderInput(order, { status: "done", assignee: "박 주무관", estimatedCost: 120000, reportIds: ["REP-1", "REP-2"], title: "배관 교체", place: "본관 2층", vendor: undefined }, "ops", at);
  check("작업 고치기: 바뀐 칸 목록", json(changed) === json(["status", "assignee", "estimatedCost", "reportIds", "title", "place"]), json(changed));
  check("작업 고치기: 완료로 바꾸면 완료 시각, 고친 시각", order.completedAt === at && order.updatedAt === at);
  const actions = order.history.map((h) => `${h.action}:${h.from ?? ""}>${h.to ?? ""}`);
  check("작업 고치기: 이력 (상태·담당·비용·신고·이름/장소)", json(actions) === json(["status:요청>완료", "assignee:>박 주무관", "cost:예상 미정>예상 120,000원", "report:>이음 REP-2", "edit:>이름·장소 고침"]), json(actions));
  const historyLength = order.history.length;
  check("작업 고치기: 같은 값이면 아무것도 바꾸지 않음", applyWorkOrderInput(order, { status: "done", assignee: "박 주무관", estimatedCost: 120000 }, "ops", "2026-12-25T00:00:00.000Z").length === 0 && order.history.length === historyLength && order.updatedAt === at);
  applyWorkOrderInput(order, { status: "in_progress" }, "ops", "2026-12-25T00:00:00.000Z");
  check("작업 고치기: 완료를 풀면 완료 시각도 지움", order.completedAt === null && order.status === "in_progress");

  const readPhoto = (value: unknown) => (value && typeof value === "object" && typeof (value as { url?: unknown }).url === "string" ? { url: (value as { url: string }).url } : null);
  const stored = normalizeWorkOrders([
    { id: "WO-1", schoolId: "s1", title: "", status: "lost", completedAt: "2026-12-01T00:00:00.000Z", estimatedCost: "50,000", actualCost: -1, reportIds: ["R1", "R1", 3], beforePhotos: [{ url: "/a" }, { url: "/b" }, { url: "/c" }, { url: "/d" }, { url: "/e" }, "x"] },
    { id: "WO-1", schoolId: "s1", title: "같은 id" },
    { id: "WO-2", title: "학교 없음" },
    { id: "WO-3", schoolId: "s1", title: "완료", status: "done", completedAt: "2026-12-02T00:00:00.000Z", scheduledDate: "2026-02-30" },
  ], readPhoto);
  check("저장된 작업: id·학교 없는 것과 같은 id는 버림", stored.length === 2 && stored[0].id === "WO-1" && stored[1].id === "WO-3");
  check("저장된 작업: 없는 상태는 요청, 완료가 아니면 완료 시각 없음", stored[0].status === "requested" && stored[0].completedAt === null && stored[1].completedAt === "2026-12-02T00:00:00.000Z");
  check("저장된 작업: 빈 이름·비용·신고·사진 정리", stored[0].title === "수리 작업" && stored[0].estimatedCost === 50000 && stored[0].actualCost === null && json(stored[0].reportIds) === json(["R1"]) && stored[0].beforePhotos.length === 4);
  check("저장된 작업: 없는 날짜는 지움", stored[1].scheduledDate === null);
  check("저장된 작업: 다시 돌려도 결과가 같음", json(normalizeWorkOrders(stored, readPhoto)) === json(stored));

  const sum = costSummary([
    { status: "done", estimatedCost: 100000, actualCost: 130000 },
    { status: "done", estimatedCost: null, actualCost: 50000 },
    { status: "in_progress", estimatedCost: 200000, actualCost: null },
    { status: "cancelled", estimatedCost: 999, actualCost: 999 },
    { status: "done", estimatedCost: 80000, actualCost: 60000 },
  ]);
  check("비용 합계: 취소는 빼고 예상·실제 합", sum.count === 4 && sum.estimatedTotal === 380000 && sum.estimatedCount === 3 && sum.actualTotal === 240000 && sum.actualCount === 3, json(sum));
  check("비용 합계: 예상 대비 실제는 둘 다 적은 완료 작업만", sum.difference === 10000 && sum.comparedCount === 2, json(sum));
  check("비용 합계: 비교할 작업이 없으면 없음", costSummary([]).difference === null);

  const toilet = (id: string, createdAt: string, extra: Record<string, unknown> = {}) => ({ id, title: id, category: "시설 고장", status: "completed", location: "화장실", locationType: "화장실", locationDetail: "2층 남자 화장실", buildingName: "본관", floor: "2층", createdAt, ...extra });
  const reports = [
    toilet("R1", "2026-05-20T03:00:00.000Z"),
    toilet("R2", "2026-08-20T03:00:00.000Z"),
    toilet("R3", "2026-09-25T03:00:00.000Z"),
    toilet("R4", "2026-10-20T03:00:00.000Z", { status: "pending" }),
    toilet("R5", "2026-10-25T03:00:00.000Z", { category: "위생 문제", status: "pending" }),
    toilet("R6", "2027-01-05T03:00:00.000Z", { status: "pending" }),
    { id: "R7", title: "R7", category: "시설 고장", status: "pending", location: "교실", locationType: "교실", locationDetail: "2-3 교실", createdAt: "2026-10-21T03:00:00.000Z" },
    toilet("R8", "2026-10-22T03:00:00.000Z", { status: "pending", moderationStatus: "held" }),
    toilet("R9", "2026-09-30T03:00:00.000Z", { status: "pending" }),
  ];
  const target = makeOrder({ id: "WO-C", status: "done", mapSpotId: "s-toilet-2", completedAt: "2026-10-01T03:00:00.000Z", reportIds: ["R3"], createdAt: "2026-09-26T03:00:00.000Z" });
  const orders = [
    makeOrder({ id: "WO-A", status: "done", mapSpotId: "s-toilet-2", completedAt: "2026-06-01T03:00:00.000Z", reportIds: ["R1"] }),
    makeOrder({ id: "WO-B", status: "done", place: "본관 2층 남자 화장실", completedAt: "2026-09-01T03:00:00.000Z", reportIds: ["R2"] }),
    target,
    makeOrder({ id: "WO-D", status: "done", mapSpotId: "s-room-23", completedAt: "2026-08-01T03:00:00.000Z" }),
    makeOrder({ id: "WO-E", status: "cancelled", mapSpotId: "s-toilet-2" }),
    makeOrder({ id: "WO-F", status: "done", mapSpotId: "s-toilet-2", completedAt: "2026-11-01T03:00:00.000Z" }),
    makeOrder({ id: "WO-G", schoolId: "s2", status: "done", mapSpotId: "s-toilet-2", completedAt: "2026-07-01T03:00:00.000Z" }),
  ];
  const timeline = repairTimeline(target, orders, reports, MAP);
  check("수리 이력: 같은 곳에서 먼저 끝낸 수리 (지도 위치 또는 이어진 신고의 장소), 최근 것부터", json(timeline.previous.map((o) => o.id)) === json(["WO-B", "WO-A"]), json(timeline.previous.map((o) => o.id)));
  check("재고장: 완료 뒤 90일 안, 같은 곳·같은 종류, 이어진 신고·공개 보류 제외", json(timeline.refaults.map((r) => r.id)) === json(["R4"]), json(timeline.refaults.map((r) => r.id)));
  check("재고장: 아직 끝나지 않은 작업은 세지 않음", repairTimeline(makeOrder({ id: "WO-X", status: "in_progress", mapSpotId: "s-toilet-2" }), orders, reports, MAP).refaults.length === 0);
}

// ---------------------------------------------------------------------------
console.log("\n=== 3) 시설 분석 ===\n");
// ---------------------------------------------------------------------------
const toiletReport = (id: string, createdAt: string, extra: Partial<InsightReport> = {}): InsightReport => ({ id, category: "시설 고장", status: "pending", location: "화장실", locationType: "화장실", locationDetail: "2층 남자 화장실", buildingName: "본관", floor: "2층", createdAt, ...extra });
{
  const regular = ["2026-01-01", "2026-01-31", "2026-03-02", "2026-04-01", "2026-05-01"].map((date, i) => toiletReport(`P${i}`, `${date}T03:00:00.000Z`));
  const merged = [...regular, toiletReport("P-same", "2026-01-02T03:00:00.000Z"), toiletReport("P-other", "2026-02-10T03:00:00.000Z", { category: "위생 문제" })];
  const steady = predictNext(merged, "시설 고장", "2026-05-10");
  check("다음 고장 예상: 3일 안 신고는 한 번으로, 다른 종류는 빼고 셈", steady?.events === 5 && json(steady?.intervals) === json([30, 30, 30, 30]), json(steady));
  check("다음 고장 예상: 간격 가운데값으로 다음 날짜, 고른 간격 5번이면 믿을 만한 정도 높음", steady?.intervalDays === 30 && steady.nextDate === "2026-05-31" && steady.confidence === "높음" && !steady.overdue, json(steady));
  check("다음 고장 예상: 근거 글에 간격과 가운데값", Boolean(steady?.basis.includes("30·30·30·30일") && steady.basis.includes("가운데값 30일")), steady?.basis);
  check("다음 고장 예상: 예상일이 지났으면 표시", predictNext(regular, "시설 고장", "2026-06-05")?.overdue === true);
  check("다음 고장 예상: 고장이 3번보다 적으면 예상하지 않음", predictNext(regular.slice(0, 2), "시설 고장", "2026-05-10") === null);
  const uneven = predictNext(["2026-01-01", "2026-01-11", "2026-03-12"].map((date, i) => toiletReport(`Q${i}`, `${date}T03:00:00.000Z`)), "시설 고장", "2026-03-20");
  check("다음 고장 예상: 간격이 들쭉날쭉하면 낮음", uneven?.confidence === "낮음" && uneven.intervalDays === 35, json(uneven));

  const T1 = toiletReport("T1", "2026-06-01T03:00:00.000Z", { status: "completed", completedAt: "2026-06-03T03:00:00.000Z", title: "세면대 누수", description: "세면대 아래로 물이 샙니다" });
  const T2 = toiletReport("T2", "2026-06-20T03:00:00.000Z", { status: "completed", completedAt: "2026-06-22T03:00:00.000Z" });
  const T3 = toiletReport("T3", "2026-11-01T03:00:00.000Z");
  const held = toiletReport("H1", "2026-11-02T03:00:00.000Z", { moderationStatus: "held" });
  const old = toiletReport("OLD", "2025-11-01T03:00:00.000Z");
  const window = (id: string, createdAt: string, detail: string): InsightReport => ({ id, category: "시설 고장", status: "pending", location: "교실", locationType: "교실", locationDetail: detail, createdAt });
  const W1 = window("W1", "2026-12-01T03:00:00.000Z", "별관 3층 창문");
  const W2 = window("W2", "2026-12-10T03:00:00.000Z", "별관 3층 창문 손잡이");
  const room = (id: string, createdAt: string): InsightReport => ({ id, category: "위생 문제", status: "pending", location: "교실", locationType: "교실", locationId: "loc-class", createdAt });
  const all = [T1, T2, T3, held, old, W1, W2, room("M1", "2026-12-05T03:00:00.000Z"), room("M2", "2026-12-06T03:00:00.000Z")];
  const workOrders = [
    { id: "WO-1", reportIds: ["T1"], status: "done", actualCost: 50000 },
    { id: "WO-2", reportIds: ["T2"], status: "cancelled", actualCost: 99999 },
    { id: "WO-3", reportIds: ["W1"], status: "in_progress", actualCost: null },
  ];
  const analysis = analyzeFacilities(all, { map: MAP, workOrders, now: NOW });
  check("시설 분석: 공개 보류·1년 지난 신고는 빼고 셈", analysis.analyzed === 7 && !analysis.enough, `${analysis.analyzed}`);
  check("자주 고장 나는 곳: 다시 고장·신고 수 순서", json(analysis.places.map((p) => p.key.startsWith("group:") ? p.reportIds[0] : p.key)) === json(["spot:s-toilet-2", "W2", "M2"]), json(analysis.places.map((p) => p.key)));
  const toilet = analysis.places[0];
  check("자주 고장 나는 곳: 지도 위치 이름, 신고 수, 처리 중, 다시 고장", toilet?.label === "본관 · 2층 · 2층 남자 화장실" && toilet.total === 3 && toilet.open === 1 && toilet.recurrences === 1 && json(toilet.reportIds) === json(["T3", "T2", "T1"]), json(toilet));
  check("자주 고장 나는 곳: 수리 작업은 취소를 빼고, 실제 수리비 합", toilet?.repairs === 1 && toilet.repairCost === 50000);
  check("자주 고장 나는 곳: 실제 기록 글", toilet?.facts[0] === "지난 1년 신고 3건 (처리 중 1건) · 시설 고장 3" && toilet.facts.includes("고친 지 30일 안에 다시 신고 1번") && toilet.facts.includes("수리 작업 1건 · 실제 수리비 50,000원"), json(toilet?.facts));
  check("자주 고장 나는 곳: 예상은 따로, 근거와 믿을 만한 정도", toilet?.prediction?.events === 3 && toilet.prediction.intervalDays === 77 && toilet.prediction.nextDate === "2027-01-17" && toilet.prediction.confidence === "낮음" && toilet.prediction.basis.includes("19·134일"), json(toilet?.prediction));
  const windows = analysis.places[1];
  check("자주 고장 나는 곳: 지도 위치가 없으면 세부 위치 낱말로 묶고, 더 자세한 장소 글", windows?.spotId === null && windows.label === "교실 · 별관 3층 창문 손잡이" && windows.total === 2 && windows.prediction === null && windows.repairCost === null, json(windows));
  check("자주 고장 나는 곳: 방이 여럿인 세부 장소는 세부 위치 없이 묶지 않음", analyzeFacilities(all, { map: MAP, now: NOW, multiRoomLocationIds: new Set(["loc-class"]) }).places.length === 2);
  check("패턴: 장소 유형 × 종류가 3건 이상인 것만, 완료 3건 미만이면 비율 없음", analysis.patterns.length === 1 && analysis.patterns[0].locationType === "화장실" && analysis.patterns[0].recurrences === 1 && analysis.patterns[0].recurrenceRate === null && analysis.patterns[0].medianDaysToRecur === 17, json(analysis.patterns));
  const suggestion = analysis.suggestions[0];
  check("점검 추천: 다시 고장 난 곳, 주기는 고장 간격의 절반 이하", analysis.suggestions.length === 1 && suggestion.name === "2층 남자 화장실 시설 고장 점검" && suggestion.cycleDays === 30 && suggestion.reason === "다시 고장 1번 · 고장 간격 가운데값 77일" && suggestion.confidence === "낮음", json(analysis.suggestions));
  const inspected = analyzeFacilities(all, { map: MAP, now: NOW, inspections: [{ id: "i1", name: "화장실 배관 점검", locationType: "화장실", place: "2층 남자 화장실" }] });
  check("점검 추천: 이미 정기 점검으로 보는 곳은 추천하지 않음", inspected.suggestions.length === 0 && inspected.places[0].inspection === "화장실 배관 점검" && inspected.places[0].facts.includes('정기 점검 "화장실 배관 점검"에서 보는 곳'));
  check("점검 추천: 장소 유형이 다른 점검 항목은 그곳을 보는 것으로 치지 않음", analyzeFacilities(all, { map: MAP, now: NOW, inspections: [{ id: "i2", name: "교실 점검", locationType: "교실", place: "2층 남자 화장실" }] }).suggestions.length === 1);

  const target = toiletReport("NEW", "2026-12-20T03:00:00.000Z", { title: "세면대 물 샘", description: "세면대 아래로 물이 샙니다" });
  const otherPlace: InsightReport = { id: "X1", category: "시설 고장", status: "pending", location: "교실", locationType: "교실", locationDetail: "가람반", title: "세면대 물 샘", description: "세면대 아래로 물이 샙니다", createdAt: "2026-12-01T03:00:00.000Z" };
  const nothingShared: InsightReport = { ...otherPlace, id: "X2", category: "위생 문제" };
  const heldCopy = toiletReport("H2", "2026-12-02T03:00:00.000Z", { moderationStatus: "held", title: "세면대 물 샘", description: "세면대 아래로 물이 샙니다" });
  const pool = [target, T1, T2, otherPlace, nothingShared, heldCopy];
  const past = comparePastReports(target, pool, { map: MAP, limit: 10 });
  check("비슷한 지난 신고: 같은 곳·같은 종류·글이 겹친 것이 먼저", past[0]?.report.id === "T1" && past[0].score > 60 && past[0].reasons.includes("같은 곳") && past[0].reasons.includes("같은 종류"), json(past.map((m) => [m.report.id, m.score, m.reasons])));
  check("비슷한 지난 신고: 같은 점수면 최근 것부터, 이유를 붙임", json(past.slice(1).map((m) => [m.report.id, m.score, m.reasons])) === json([["X1", 60, ["같은 종류", "글 100% 겹침"]], ["T2", 60, ["같은 곳", "같은 종류"]]]), json(past.map((m) => [m.report.id, m.score, m.reasons])));
  check("비슷한 지난 신고: 55점 미만·자기 자신·공개 보류는 빼고, limit 만큼", past.length === 3 && comparePastReports(target, pool, { map: MAP, limit: 1 }).length === 1);
}

// ---------------------------------------------------------------------------
console.log("\n=== 4) 관리 지표 ===\n");
// ---------------------------------------------------------------------------
{
  const report = (id: string, riskLevel: string, createdAgo: number, doneAfter: number | null, detail: string, category: string, extra: Partial<ScoreReport> = {}): ScoreReport => ({
    id, schoolId: "s1", riskLevel, category, location: "교실", locationType: "교실", locationDetail: detail,
    createdAt: iso(NOW - createdAgo), status: doneAfter === null ? "pending" : "completed", completedAt: doneAfter === null ? null : iso(NOW - createdAgo + doneAfter), ...extra,
  });
  const reports: ScoreReport[] = [
    report("U1", "긴급", 50 * DAY, 12 * HOUR, "가람반", "안전 위험"),
    report("U2", "긴급", 45 * DAY, 12 * HOUR, "나래반", "안전 위험"),
    report("U3", "긴급", 40 * DAY, 12 * HOUR, "다온반", "안전 위험"),
    report("U4", "긴급", 3 * DAY, null, "라온반", "안전 위험"),
    report("U5", "긴급", HOUR, null, "마루반", "안전 위험"),
    report("M1", "중간", 60 * DAY, 2 * DAY, "바다반", "시설 고장"),
    report("M2", "중간", 59 * DAY, 2 * DAY, "사랑반", "시설 고장"),
    report("M3", "중간", 58 * DAY, 2 * DAY, "아라반", "시설 고장"),
    report("M4", "중간", 57 * DAY, 2 * DAY, "자람반", "시설 고장"),
    report("M5", "중간", 56 * DAY, 2 * DAY, "차오반", "시설 고장"),
    report("R1", "중간", 48 * DAY, DAY, "바다반", "시설 고장"), // M1 을 고친 지 10일 만에 같은 곳 → 재고장
    report("HELD", "긴급", 2 * DAY, null, "하늘반", "안전 위험", { moderationStatus: "held" }),
    report("DEL", "긴급", 2 * DAY, null, "하늘반", "안전 위험", { deletedAt: iso(NOW - DAY) }),
  ];
  const inspections: ScoreInspection[] = [
    { cycleDays: 30, createdAt: iso(NOW - 100 * DAY), logs: [{ at: iso(NOW - 10 * DAY) }] },
    { cycleDays: 7, createdAt: iso(NOW - 100 * DAY), logs: [{ at: iso(NOW - 20 * DAY) }] },
    { cycleDays: 30, createdAt: iso(NOW - 5 * DAY), logs: [] },
  ];
  const result = computeSafetyScore(reports, inspections, { now: NOW, periodDays: 90 });
  const item = (key: string) => result.items.find((i) => i.key === key);
  check("관리 지표: 다섯 항목", json(result.items.map((i) => i.key)) === json(["urgent", "speed", "refault", "inspection", "deadline"]));
  check("긴급 신고 처리율: 기한이 지났거나 끝난 긴급만, 공개 보류·지운 신고 제외", item("urgent")?.score === 75 && item("urgent")?.sample === 4 && item("urgent")?.value === "4건 중 3건 처리 (75%)", json(item("urgent")));
  check("평균 처리 시간: 2일 이하는 100점", item("speed")?.score === 100 && item("speed")?.value === "9건 평균 33시간", json(item("speed")));
  check("재고장 발생률: 고친 뒤 30일 안 같은 곳·같은 종류", item("refault")?.score === 72 && item("refault")?.value === "9건 중 1건 다시 고장 (11%)", json(item("refault")));
  check("정기 점검 이행률: 다음 점검일을 넘기지 않은 항목", item("inspection")?.score === 67 && item("inspection")?.value === "3개 항목 중 2개 제때 점검 (67%)", json(item("inspection")));
  check("처리 기한 준수율: 기한 지난 미완료 포함", item("deadline")?.score === 90 && item("deadline")?.value === "10건 중 9건 기한 안 (90%) · 기한 지난 미완료 1건", json(item("deadline")));
  check("종합 점수: 항목 평균과 등급", result.score === 81 && result.grade === "양호" && result.pending === null, json(result));

  const short = computeSafetyScore(reports, inspections, { now: NOW, periodDays: 30 });
  check("기록이 모자란 항목은 점수 없음", short.items.filter((i) => i.score === null).length === 4 && short.items.find((i) => i.key === "inspection")?.score === 67, json(short.items.map((i) => [i.key, i.score, i.sample])));
  check("점수가 있는 항목이 3개보다 적으면 종합 점수를 정하지 않음", short.score === null && short.grade === null && Boolean(short.pending?.includes("1개")), json(short));
  const empty = computeSafetyScore([], [], { now: NOW });
  check("기록이 없으면 점수 없음", empty.score === null && empty.items.every((i) => i.score === null) && Boolean(empty.pending?.includes("0개")));
  check("등급 경계: 90 우수 · 75 양호 · 60 보통 · 그 밑 개선 필요", gradeOf(90) === "우수" && gradeOf(89) === "양호" && gradeOf(75) === "양호" && gradeOf(74) === "보통" && gradeOf(60) === "보통" && gradeOf(59) === "개선 필요");
}

// ---------------------------------------------------------------------------
console.log("\n=== 5) 현황 ===\n");
// ---------------------------------------------------------------------------
{
  const reports: DashboardReport[] = [
    { id: "A", title: "창문 깨짐", category: "안전 위험", status: "reviewing", riskLevel: "긴급", assignee: "박 주무관", location: "교실", locationType: "교실", buildingName: "본관", createdAt: iso(NOW - 2 * DAY),
      history: [{ at: iso(NOW - 2 * DAY + HOUR), action: "status", actor: "staff", actorName: "박 주무관", from: "pending", to: "reviewing" }] },
    { id: "B", title: "세면대 물", category: "시설 고장", status: "pending", riskLevel: "높음", assignee: null, location: "화장실", locationType: "화장실", locationDetail: "2층 남자 화장실", floor: "2층", createdAt: iso(NOW - 12 * HOUR) },
    { id: "C", title: "형광등", category: "시설 고장", status: "completed", riskLevel: "중간", assignee: "박 주무관", location: "교실", locationType: "교실", buildingName: "별관", createdAt: iso(NOW - 10 * DAY), completedAt: iso(NOW - 9 * DAY),
      history: [{ at: iso(NOW - 10 * DAY + HOUR), action: "assignee", actor: "staff" }, { at: iso(NOW - 9 * DAY), action: "status", actor: "staff" }] },
    { id: "D", title: "사물함", category: "시설 고장", status: "completed", riskLevel: "중간", assignee: "김 주무관", location: "교실", locationType: "교실", createdAt: iso(NOW - 60 * DAY), completedAt: iso(NOW - 5 * DAY) },
    { id: "E", title: "교실 의자", category: "시설 고장", status: "pending", moderationStatus: "held", riskLevel: "높음", location: "교실", locationType: "교실", createdAt: iso(NOW - DAY),
      history: [{ at: iso(NOW - HOUR), action: "moderation", actor: "system" }] },
    { id: "F", title: "쓰레기", category: "위생 문제", status: "pending", riskLevel: "낮음", assignee: null, location: "운동장", locationType: "운동장", createdAt: iso(NOW - 40 * DAY) },
    { id: "G", title: "옛 신고", category: "기타", status: "completed", riskLevel: "낮음", location: "교실", locationType: "교실", createdAt: iso(NOW - 100 * DAY), completedAt: iso(NOW - 90 * DAY) },
  ];
  const dash = buildDashboard(reports, { now: NOW, periodDays: 30, map: MAP });
  const t = dash.totals;
  check("현황 합계: 처리할·접수·해결률·처리 완료", t.open === 3 && t.received === 3 && t.resolvedOfReceived === 1 && t.resolutionRate === 33 && t.completed === 2, json(t));
  check("현황 합계: 평균 처리 시간은 기간 안 완료 신고로", t.avgHours === 672, `${t.avgHours}`);
  check("현황 합계: 기한 초과·처리 안 된 긴급·공개 전 검토", t.overdue === 2 && t.urgentOpen === 1 && t.held === 1 && t.unanalyzedOpen === 0, json(t));
  check("먼저 볼 신고: 기한 초과 먼저, 그다음 위험도", json(dash.attention.map((r) => r.id)) === json(["A", "F", "B"]) && dash.attentionTotal === 3);
  const limited = buildDashboard(reports, { now: NOW, periodDays: 30, map: MAP, attentionLimit: 2, activityLimit: 2 });
  check("먼저 볼 신고: 개수 제한과 전체 수", limited.attention.length === 2 && limited.attentionTotal === 3 && limited.activity.length === 2);
  check("건물별: 지도 위치의 건물, 없으면 신고에 적은 건물", json(dash.byBuilding) === json([{ label: "본관", total: 2, open: 2, overdue: 1 }, { label: "건물 모름", total: 1, open: 1, overdue: 1 }, { label: "별관", total: 1, open: 0, overdue: 0 }]), json(dash.byBuilding));
  const noMap = buildDashboard(reports, { now: NOW, periodDays: 30 });
  check("건물별: 지도가 없으면 신고에 적은 건물만", noMap.byBuilding.find((row) => row.label === "건물 모름")?.total === 2, json(noMap.byBuilding));
  check("장소별: 처리 중 → 신고 수 → 이름 순", json(dash.byPlace.map((row) => row.label)) === json(["교실", "운동장", "화장실"]), json(dash.byPlace));
  check("문제 종류별", json(dash.byCategory.map((row) => [row.label, row.total, row.open])) === json([["시설 고장", 2, 1], ["안전 위험", 1, 1], ["위생 문제", 1, 1]]), json(dash.byCategory));
  const people = dash.byAssignee.map((row) => [row.name, row.open, row.overdue, row.urgentOpen, row.completed, row.avgHours]);
  check("담당자별: 처리 중·기한 초과·긴급·완료·평균, 미지정은 맨 끝", json(people) === json([["박 주무관", 1, 1, 1, 1, 24], ["김 주무관", 0, 0, 0, 1, 1320], ["미지정", 2, 1, 0, 0, null]]), json(people));
  check("최근 활동: 최근 것부터", json(dash.activity.map((a) => a.reportId)) === json(["E", "A", "C", "C"]) && dash.activity[0].reportTitle === "교실 의자", json(dash.activity));
  check("주별: 8주, 이번 주 월요일까지", dash.weeks.length === 8 && dash.weeks[7].weekStart === "2026-12-21" && dash.weeks[7].label === "12/21" && dash.weeks[0].weekStart === "2026-11-02");
  const week = (start: string) => dash.weeks.find((w) => w.weekStart === start);
  check("주별: 접수·처리 완료 (공개 보류 제외)", week("2026-12-21")?.received === 2 && week("2026-12-21")?.completed === 0 && week("2026-12-14")?.received === 1 && week("2026-12-14")?.completed === 2 && week("2026-11-09")?.received === 1, json(dash.weeks));
  check("주 시작: 한국 시간 월요일 0시 기준", weekStartOf(Date.parse("2026-12-20T15:30:00.000Z")) === "2026-12-21" && weekStartOf(Date.parse("2026-12-20T14:30:00.000Z")) === "2026-12-14");
  check("처리 시간 글: 48시간 미만은 시간, 이상은 일", formatDuration(null) === "-" && formatDuration(3.46) === "3.5시간" && formatDuration(50) === "2.1일");
  const quiet = buildDashboard([reports[6]], { now: NOW, periodDays: 30 });
  check("기간 안 접수가 없으면 해결률 없음", quiet.totals.resolutionRate === null && quiet.totals.avgHours === null);
}

// ---------------------------------------------------------------------------
console.log("\n=== 6) 수리 작업 요청서 ===\n");
// ---------------------------------------------------------------------------
{
  const html = buildRepairOrderHtml({
    order: {
      id: "WO-20261224-01", title: "<b>배관</b> 교체", description: "세면대 하부 배관 교체", category: "시설 고장", place: "본관 2층 남자 화장실", statusLabel: "일정 잡힘",
      assignee: "시설팀 박 주무관", vendor: "한빛설비", scheduledDate: "2026-12-26", completedAt: null, estimatedCost: 1200000, actualCost: null,
      createdAt: "2026-12-24T03:00:00.000Z", createdBy: "ops", beforePhotos: [{ url: "/api/photos/2026-12/before.png", name: null, size: null }], afterPhotos: [],
    },
    schoolName: "창의경영고등학교",
    spotName: "본관 · 2층 · 2층 남자 화장실",
    reports: [
      { id: "REP-20261219-0001", title: "화장실 바닥 물", createdAt: "2026-12-19T00:00:00.000Z", status: "pending", visibility: "public", category: "시설 고장", locationType: "화장실", location: "화장실", locationDetail: "2층 남자 화장실" },
      { id: "REP-20261220-0002", title: "몰래 적은 제목", createdAt: "2026-12-20T00:00:00.000Z", status: "pending", visibility: "private", category: "안전 위험", locationType: "화장실", location: "화장실", locationDetail: "비밀 장소" },
    ],
    previous: [{ id: "WO-20260601-01", title: "세면대 트랩 교체", completedAt: "2026-06-01T03:00:00.000Z", actualCost: 82000 }],
    origin: "https://schoolfix.example",
  });
  check("요청서: 작업 번호·지도 위치·비용", html.includes("WO-20261224-01") && html.includes("지도: 본관 · 2층 · 2층 남자 화장실") && html.includes("1,200,000원") && html.includes("미정"));
  check("요청서: 글은 HTML 로 해석되지 않게", html.includes("&lt;b&gt;배관&lt;/b&gt;") && !html.includes("<b>배관</b>"));
  check("요청서: 공개 신고는 제목과 장소", html.includes("화장실 바닥 물") && html.includes("REP-20261219-0001"));
  check("요청서: 학교만 보기 신고는 접수번호만 (제목·장소 빼고)", html.includes("REP-20261220-0002") && html.includes("(학교만 보기 신고)") && !html.includes("몰래 적은 제목") && !html.includes("비밀 장소"));
  check("요청서: 같은 곳의 지난 수리", html.includes("WO-20260601-01") && html.includes("82,000원"));
  check("요청서: 사진은 사이트 주소를 붙여 넣음", html.includes('src="https://schoolfix.example/api/photos/2026-12/before.png"'));
}

console.log(`\n${"=".repeat(60)}`);
console.log(`통과 ${passed} / 실패 ${failed}`);
if (failures.length) {
  console.log("\n실패 목록:");
  failures.forEach((f) => console.log(`  - ${f}`));
}
console.log("=".repeat(60));
process.exit(failed > 0 ? 1 : 0);
