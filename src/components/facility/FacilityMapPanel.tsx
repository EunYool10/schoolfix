import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, MouseEvent } from "react";
import { ImagePlus, Loader2, MapPin, Pencil, Plus, Trash2, X } from "lucide-react";
import type { StaffReport } from "../../types";
import { computeSla, slaLabel } from "../../utils/sla";
import { preparePhoto } from "../../utils/imageCompress";
import { MAP_LIMITS, newMapId, spotIndex, spotTone, summarizeSpots, type MapBuilding, type MapSpot, type SpotSummary } from "../../utils/facilityMap";
import { STATUS_MAP } from "../../types";
import { PanelState } from "../PanelState";
import { reportPlace } from "../StaffReportPanel";
import { errorText, requestJson, type ClientMap, type FacilityData, type PhotoView } from "./facilityData";

type Draft = Array<MapBuilding<PhotoView>>;

interface Props {
  schoolId: string;
  data: FacilityData;
  reports: StaffReport[];
  onMapSaved: (map: ClientMap) => void;
  onReload: () => void;
  onOpenReport: (id: string) => void;
}

/** 점 색 — 글자 설명과 함께 쓴다 (색만으로 구분하지 않게 숫자·범례를 붙인다) */
const TONE: Record<ReturnType<typeof spotTone>, { dot: string; label: string }> = {
  urgent: { dot: "bg-rose-600 text-white ring-rose-200", label: "긴급·높음 또는 기한 초과" },
  open: { dot: "bg-amber-500 text-white ring-amber-200", label: "처리 중" },
  done: { dot: "bg-emerald-600 text-white ring-emerald-200", label: "처리 완료만" },
  none: { dot: "bg-white text-slate-500 ring-slate-300", label: "신고 없음" },
};

const pct = (value: number) => `${Math.round(value * 1000) / 10}%`;
const clamp01 = (value: number) => Math.max(0, Math.min(1, Math.round(value * 10000) / 10000));

function spotAria(spot: MapSpot, summary: SpotSummary | undefined) {
  if (!summary || summary.total === 0) return `${spot.name}: 신고 없음`;
  return `${spot.name}: 신고 ${summary.total}건, 처리 중 ${summary.open}건${summary.severeOpen ? `, 긴급·높음 ${summary.severeOpen}건` : ""}${summary.overdueOpen ? `, 기한 초과 ${summary.overdueOpen}건` : ""}`;
}

/**
 * 학교 지도 — 건물 · 층 · 위치 점. 점마다 신고 수를 보여 주고, 점을 누르면 그 곳의 신고를 본다.
 * 실제 도면이 없으면 학교 구조를 만들어 넣지 않는다. 운영진이 건물·층을 등록하고 도면 사진을 올리거나 빈 칸에 위치를 찍는다.
 */
export function FacilityMapPanel({ schoolId, data, reports, onMapSaved, onReload, onOpenReport }: Props) {
  const map = data.map;
  const [buildingId, setBuildingId] = useState<string | null>(map.buildings[0]?.id ?? null);
  const [floorId, setFloorId] = useState<string | null>(map.buildings[0]?.floors[0]?.id ?? null);
  const [spotId, setSpotId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [draftBase, setDraftBase] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<"save" | "plan" | null>(null);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [notice, setNotice] = useState("");
  const [showUnlinked, setShowUnlinked] = useState(false);
  const canvasRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const editing = draft !== null;
  const buildings: Draft = draft ?? map.buildings;
  const building = buildings.find((item) => item.id === buildingId) ?? buildings[0] ?? null;
  const floor = building?.floors.find((item) => item.id === floorId) ?? building?.floors[0] ?? null;
  const savedFloorIds = useMemo(() => new Set(map.buildings.flatMap((b) => b.floors.map((f) => f.id))), [map]);

  // 지도가 바뀌어 고른 건물·층이 없어졌으면 첫 번째로
  useEffect(() => {
    if (!building) { setBuildingId(buildings[0]?.id ?? null); return; }
    if (building.id !== buildingId) setBuildingId(building.id);
    if ((floor?.id ?? null) !== floorId) setFloorId(floor?.id ?? null);
  }, [building, buildings, buildingId, floor, floorId]);

  const summary = useMemo(() => summarizeSpots(reports, map, (report) => computeSla(report).overdue), [reports, map]);
  const index = useMemo(() => spotIndex(map), [map]);
  const reportsById = useMemo(() => new Map(reports.map((report) => [report.id, report])), [reports]);
  const selected = floor?.spots.find((spot) => spot.id === spotId) ?? null;
  const placeOptions = data.locations.places.filter((place) => !selected?.locationType || place.type === selected.locationType);

  // ---------------------------------------------------------------------------
  // 편집
  // ---------------------------------------------------------------------------

  const startEdit = () => {
    setDraft(map.buildings.map((b) => ({ ...b, floors: b.floors.map((f) => ({ ...f, spots: f.spots.map((s) => ({ ...s, keywords: [...s.keywords] })) })) })));
    setDraftBase(map.updatedAt);
    setDirty(false); setError(""); setNotice(""); setConflict(false);
  };
  const cancelEdit = () => {
    if (dirty && !window.confirm("저장하지 않은 변경 내용을 버릴까요?")) return;
    setDraft(null); setDirty(false); setError(""); setConflict(false);
  };
  const change = (next: (current: Draft) => Draft) => {
    setDraft((current) => (current ? next(current) : current));
    setDirty(true);
  };
  const changeFloor = (fn: (spots: MapSpot[]) => MapSpot[]) => change((current) => current.map((b) => b.id !== building?.id ? b : { ...b, floors: b.floors.map((f) => f.id !== floor?.id ? f : { ...f, spots: fn(f.spots) }) }));
  const changeSpot = (id: string, patch: Partial<MapSpot>) => changeFloor((spots) => spots.map((spot) => (spot.id === id ? { ...spot, ...patch } : spot)));

  const addBuilding = () => {
    const name = window.prompt("건물 이름 (예: 본관, 별관, 체육관)")?.trim();
    if (!name) return;
    if (buildings.some((b) => b.name === name)) { setError(`건물 "${name}"이(가) 이미 있습니다.`); return; }
    const id = newMapId("b");
    const firstFloor = { id: newMapId("f"), label: "1층", plan: null, spots: [] };
    change((current) => [...current, { id, name: name.slice(0, MAP_LIMITS.name), floors: [firstFloor] }]);
    setBuildingId(id); setFloorId(firstFloor.id); setSpotId(null);
  };
  const renameBuilding = () => {
    if (!building) return;
    const name = window.prompt("건물 이름", building.name)?.trim();
    if (!name || name === building.name) return;
    change((current) => current.map((b) => (b.id === building.id ? { ...b, name: name.slice(0, MAP_LIMITS.name) } : b)));
  };
  const removeBuilding = () => {
    if (!building) return;
    const spots = building.floors.reduce((sum, f) => sum + f.spots.length, 0);
    if (!window.confirm(`"${building.name}" 건물을 지울까요? 층 ${building.floors.length}개와 위치 ${spots}개, 올린 도면도 저장할 때 함께 지워집니다.`)) return;
    change((current) => current.filter((b) => b.id !== building.id));
    setSpotId(null);
  };
  const addFloor = () => {
    if (!building) return;
    const label = window.prompt("층 이름 (예: 2층, 지하 1층, 옥상)")?.trim();
    if (!label) return;
    if (building.floors.some((f) => f.label === label)) { setError(`${building.name}에 "${label}"이(가) 이미 있습니다.`); return; }
    const id = newMapId("f");
    change((current) => current.map((b) => (b.id === building.id ? { ...b, floors: [...b.floors, { id, label: label.slice(0, MAP_LIMITS.name), plan: null, spots: [] }] } : b)));
    setFloorId(id); setSpotId(null);
  };
  const renameFloor = () => {
    if (!building || !floor) return;
    const label = window.prompt("층 이름", floor.label)?.trim();
    if (!label || label === floor.label) return;
    change((current) => current.map((b) => b.id !== building.id ? b : { ...b, floors: b.floors.map((f) => (f.id === floor.id ? { ...f, label: label.slice(0, MAP_LIMITS.name) } : f)) }));
  };
  const removeFloor = () => {
    if (!building || !floor) return;
    if (!window.confirm(`${building.name} ${floor.label}을(를) 지울까요? 위치 ${floor.spots.length}개${floor.plan ? "와 도면" : ""}도 저장할 때 함께 지워집니다.`)) return;
    change((current) => current.map((b) => (b.id === building.id ? { ...b, floors: b.floors.filter((f) => f.id !== floor.id) } : b)));
    setSpotId(null);
  };
  const addSpot = () => {
    if (!floor) return;
    if (floor.spots.length >= MAP_LIMITS.spotsPerFloor) { setError(`위치는 층마다 ${MAP_LIMITS.spotsPerFloor}개까지 찍을 수 있습니다.`); return; }
    let n = floor.spots.length + 1;
    while (floor.spots.some((spot) => spot.name === `새 위치 ${n}`)) n += 1;
    const spot: MapSpot = { id: newMapId("s"), name: `새 위치 ${n}`, x: 0.5, y: 0.5, locationType: null, locationId: null, keywords: [] };
    changeFloor((spots) => [...spots, spot]);
    setSpotId(spot.id);
  };
  const removeSpot = (id: string) => {
    changeFloor((spots) => spots.filter((spot) => spot.id !== id));
    setSpotId(null);
  };

  /** 편집 중 빈 곳을 누르면 고른 위치를 그 자리로 옮긴다 */
  const onCanvasClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!editing || !selected || event.target !== event.currentTarget && !(event.target as HTMLElement).dataset.canvas) return;
    const rect = event.currentTarget.getBoundingClientRect();
    changeSpot(selected.id, { x: clamp01((event.clientX - rect.left) / rect.width), y: clamp01((event.clientY - rect.top) / rect.height) });
  };
  /** 편집 중 위치 점에서 화살표 키로 옮긴다 (Shift 를 누르면 크게) */
  const onSpotKey = (event: KeyboardEvent<HTMLButtonElement>, spot: MapSpot) => {
    if (!editing) return;
    const step = event.shiftKey ? 0.05 : 0.01;
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    setSpotId(spot.id);
    changeSpot(spot.id, { x: clamp01(spot.x + move[0]), y: clamp01(spot.y + move[1]) });
  };

  const save = async () => {
    if (!draft) return;
    setBusy("save"); setError(""); setNotice(""); setConflict(false);
    try {
      const body = { baseUpdatedAt: draftBase, buildings: draft.map((b) => ({ id: b.id, name: b.name, floors: b.floors.map((f) => ({ id: f.id, label: f.label, spots: f.spots })) })) };
      const json = await requestJson<{ map: ClientMap }>(`/api/staff/facility-map?schoolId=${encodeURIComponent(schoolId)}`, { method: "PUT", body: JSON.stringify(body) }, "지도를 저장하지 못했습니다.");
      onMapSaved(json.map);
      setDraft(null); setDirty(false);
      setNotice("학교 지도를 저장했습니다.");
    } catch (err) {
      const message = errorText(err, "지도를 저장하지 못했습니다.");
      setError(message);
      setConflict(/그사이/.test(message));
    } finally { setBusy(null); }
  };

  const uploadPlan = async (file: File) => {
    if (!floor) return;
    setBusy("plan"); setError(""); setNotice("");
    try {
      const photo = await preparePhoto(file);
      const json = await requestJson<{ map: ClientMap }>(`/api/staff/facility-map/floors/${encodeURIComponent(floor.id)}/plan?schoolId=${encodeURIComponent(schoolId)}`, { method: "POST", body: JSON.stringify({ photo: { dataUrl: photo.dataUrl, name: photo.name } }) }, "도면을 올리지 못했습니다.");
      onMapSaved(json.map);
      const plan = json.map.buildings.flatMap((b) => b.floors).find((f) => f.id === floor.id)?.plan ?? null;
      // 편집 중이면 도면만 바꿔 끼우고, 저장할 때 기준 시각도 새 것으로 (도면만 바뀌었으므로)
      if (draft) {
        setDraft((current) => current?.map((b) => ({ ...b, floors: b.floors.map((f) => (f.id === floor.id ? { ...f, plan } : f)) })) ?? null);
        setDraftBase(json.map.updatedAt);
      }
      setNotice(`${building?.name ?? ""} ${floor.label} 도면을 올렸습니다.`);
    } catch (err) { setError(errorText(err, "도면을 올리지 못했습니다.")); }
    finally { setBusy(null); if (fileRef.current) fileRef.current.value = ""; }
  };
  const removePlan = async () => {
    if (!floor?.plan || !window.confirm(`${floor.label} 도면을 지울까요? 위치 점은 그대로 남습니다.`)) return;
    setBusy("plan"); setError(""); setNotice("");
    try {
      const json = await requestJson<{ map: ClientMap }>(`/api/staff/facility-map/floors/${encodeURIComponent(floor.id)}/plan?schoolId=${encodeURIComponent(schoolId)}`, { method: "DELETE" }, "도면을 지우지 못했습니다.");
      onMapSaved(json.map);
      if (draft) {
        setDraft((current) => current?.map((b) => ({ ...b, floors: b.floors.map((f) => (f.id === floor.id ? { ...f, plan: null } : f)) })) ?? null);
        setDraftBase(json.map.updatedAt);
      }
      setNotice("도면을 지웠습니다.");
    } catch (err) { setError(errorText(err, "도면을 지우지 못했습니다.")); }
    finally { setBusy(null); }
  };

  // ---------------------------------------------------------------------------
  // 빈 지도
  // ---------------------------------------------------------------------------

  if (!editing && map.buildings.length === 0) {
    return (
      <div className="space-y-3">
        {notice && <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</p>}
        <PanelState kind="empty" title="아직 등록한 학교 지도가 없습니다.">
          {data.canEditMap ? (
            <>
              <p>건물과 층을 직접 등록하고, 층마다 실제 도면 사진을 올린 뒤 위치를 찍습니다. 도면이 없으면 빈 칸에 위치만 찍어도 됩니다. 학교 구조는 자동으로 만들지 않습니다.</p>
              <button type="button" onClick={() => { startEdit(); setTimeout(addBuilding, 0); }} className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-blue-700"><Plus className="h-4 w-4" />첫 건물 등록</button>
            </>
          ) : <p>운영진이 학교 지도를 등록하면 위치별 신고를 여기에서 볼 수 있습니다.</p>}
        </PanelState>
      </div>
    );
  }

  const tabClass = (active: boolean) => `-mb-px shrink-0 whitespace-nowrap border-b-[3px] px-1 pb-2 pt-1 text-[15px] ${active ? "border-blue-600 font-bold text-slate-900" : "border-transparent font-medium text-slate-500 hover:text-slate-800"}`;
  const toolButton = "inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:border-slate-400 disabled:opacity-50";

  return (
    <div className="space-y-4">
      {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700"><span>{error}</span>{conflict && <button type="button" onClick={() => { setDraft(null); setDirty(false); setConflict(false); setError(""); onReload(); }} className="rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-bold text-rose-800">지도 새로 불러오기 (내 변경은 버림)</button>}</div>}
      {notice && <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</p>}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-slate-500">{map.updatedAt ? `마지막 수정 ${new Date(map.updatedAt).toLocaleString("ko-KR")}${map.updatedBy ? ` · ${map.updatedBy}` : ""}` : "아직 저장하지 않은 지도"}</p>
        {data.canEditMap && (editing ? (
          <div className="flex gap-2">
            <button type="button" onClick={cancelEdit} className={toolButton}>취소</button>
            <button type="button" onClick={() => void save()} disabled={busy !== null || !dirty} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50">{busy === "save" && <Loader2 className="h-4 w-4 animate-spin" />}지도 저장</button>
          </div>
        ) : <button type="button" onClick={startEdit} className={toolButton}><Pencil className="h-4 w-4" />지도 고치기</button>)}
      </div>

      <nav aria-label="건물" className="-mx-1 flex items-center gap-4 overflow-x-auto border-b border-slate-200 px-1">
        {buildings.map((b) => <button key={b.id} type="button" onClick={() => { setBuildingId(b.id); setFloorId(b.floors[0]?.id ?? null); setSpotId(null); }} aria-pressed={b.id === building?.id} className={tabClass(b.id === building?.id)}>{b.name}</button>)}
        {editing && <button type="button" onClick={addBuilding} disabled={buildings.length >= MAP_LIMITS.buildings} className="mb-1 inline-flex shrink-0 items-center gap-1 text-sm font-semibold text-blue-700 disabled:opacity-50"><Plus className="h-4 w-4" />건물</button>}
      </nav>

      {building && (
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label={`${building.name} 층`} className="flex flex-wrap gap-1.5">
            {building.floors.map((f) => <button key={f.id} type="button" onClick={() => { setFloorId(f.id); setSpotId(null); }} aria-pressed={f.id === floor?.id} className={`h-9 rounded-lg border px-3 text-sm ${f.id === floor?.id ? "border-blue-600 bg-blue-50 font-bold text-blue-800" : "border-slate-300 bg-white text-slate-600 hover:border-slate-400"}`}>{f.label}</button>)}
          </div>
          {editing && (
            <div className="flex flex-wrap gap-1.5">
              <button type="button" onClick={addFloor} disabled={building.floors.length >= MAP_LIMITS.floorsPerBuilding} className={toolButton}><Plus className="h-4 w-4" />층</button>
              <button type="button" onClick={renameBuilding} className={toolButton}>건물 이름</button>
              <button type="button" onClick={removeBuilding} className={`${toolButton} text-rose-700`}><Trash2 className="h-4 w-4" />건물</button>
            </div>
          )}
        </div>
      )}

      {building && building.floors.length === 0 && <PanelState kind="empty" compact title={`${building.name}에 등록한 층이 없습니다.`}>{editing ? "위의 '층' 버튼으로 층을 더하세요." : "운영진이 층을 등록하면 보입니다."}</PanelState>}

      {floor && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
          <div className="space-y-2">
            {editing && (
              <div className="flex flex-wrap items-center gap-1.5">
                <button type="button" onClick={addSpot} className={toolButton}><MapPin className="h-4 w-4" />위치 추가</button>
                <button type="button" onClick={renameFloor} className={toolButton}>층 이름</button>
                {savedFloorIds.has(floor.id) ? (
                  <>
                    <button type="button" onClick={() => fileRef.current?.click()} disabled={busy !== null} className={toolButton}>{busy === "plan" ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImagePlus className="h-4 w-4" />}{floor.plan ? "도면 바꾸기" : "도면 올리기"}</button>
                    {floor.plan && <button type="button" onClick={() => void removePlan()} disabled={busy !== null} className={toolButton}>도면 지우기</button>}
                  </>
                ) : <span className="text-xs text-slate-500">새 층은 지도를 저장한 뒤 도면을 올릴 수 있습니다.</span>}
                <button type="button" onClick={removeFloor} className={`${toolButton} text-rose-700`}><Trash2 className="h-4 w-4" />층</button>
                <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; if (file) void uploadPlan(file); }} />
              </div>
            )}
            <div
              ref={canvasRef}
              data-canvas="1"
              onClick={onCanvasClick}
              className={`relative w-full overflow-hidden rounded-2xl border border-slate-200 ${floor.plan ? "bg-white" : "aspect-[4/3] bg-[linear-gradient(#e2e8f0_1px,transparent_1px),linear-gradient(90deg,#e2e8f0_1px,transparent_1px)] bg-[size:10%_10%] bg-slate-50"} ${editing && selected ? "cursor-crosshair" : ""}`}
            >
              {floor.plan ? <img src={floor.plan.url} alt={`${building?.name} ${floor.label} 도면`} data-canvas="1" className="block w-full select-none" draggable={false} /> : floor.spots.length === 0 && <p data-canvas="1" className="absolute inset-0 flex items-center justify-center px-6 text-center text-sm text-slate-500">{editing ? "도면이 없습니다. '도면 올리기'로 실제 도면 사진을 올리거나, '위치 추가'로 빈 칸에 위치를 찍으세요." : "이 층에는 아직 도면과 위치가 없습니다."}</p>}
              {floor.spots.map((spot) => {
                const info = summary.bySpot.get(spot.id);
                const tone = TONE[spotTone(info)];
                const active = spot.id === selected?.id;
                return (
                  <button
                    key={spot.id}
                    type="button"
                    onClick={(event) => { event.stopPropagation(); setSpotId(spot.id); }}
                    onKeyDown={(event) => onSpotKey(event, spot)}
                    aria-label={spotAria(spot, info)}
                    aria-pressed={active}
                    title={spot.name}
                    style={{ left: pct(spot.x), top: pct(spot.y) }}
                    className={`absolute flex h-7 min-w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full px-1 text-xs font-bold shadow-sm ring-2 ${tone.dot} ${active ? "outline outline-[3px] outline-offset-2 outline-blue-600" : ""}`}
                  >
                    {info?.open ? info.open : info?.total ? "✓" : ""}
                  </button>
                );
              })}
            </div>
            <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600" aria-label="점 색 설명">
              {(["urgent", "open", "done", "none"] as const).map((key) => <li key={key} className="flex items-center gap-1.5"><span className={`inline-block h-3 w-3 rounded-full ring-2 ${TONE[key].dot}`} aria-hidden />{TONE[key].label}</li>)}
              <li className="text-slate-500">점 안 숫자 = 처리 중 신고 수</li>
            </ul>
            {editing && <p className="text-xs text-slate-500">위치를 고른 뒤 지도 빈 곳을 누르면 그 자리로 옮겨집니다. 키보드로는 위치 점에서 화살표 키(Shift 와 함께 누르면 크게)로 옮깁니다.</p>}
          </div>

          <aside className="space-y-3" aria-label="위치 정보">
            {selected && editing ? (
              <div className="space-y-3 rounded-2xl border border-blue-200 bg-white p-4">
                <div className="flex items-center justify-between"><h3 className="text-sm font-bold text-slate-900">위치 고치기</h3><button type="button" onClick={() => setSpotId(null)} aria-label="닫기" className="rounded p-1 text-slate-400 hover:text-slate-700"><X className="h-4 w-4" /></button></div>
                <label className="block text-xs font-semibold text-slate-700">이름<input value={selected.name} maxLength={MAP_LIMITS.name} onChange={(event) => changeSpot(selected.id, { name: event.target.value })} className="mt-1 block w-full px-3 py-2 text-sm" /></label>
                <label className="block text-xs font-semibold text-slate-700">장소 유형<select value={selected.locationType ?? ""} onChange={(event) => changeSpot(selected.id, { locationType: event.target.value || null, locationId: null })} className="mt-1 block w-full px-3 py-2 text-sm"><option value="">정하지 않음</option>{data.locations.types.map((type) => <option key={type} value={type}>{type}</option>)}</select></label>
                <label className="block text-xs font-semibold text-slate-700">학교 세부 장소<select value={selected.locationId ?? ""} onChange={(event) => changeSpot(selected.id, { locationId: event.target.value || null })} className="mt-1 block w-full px-3 py-2 text-sm"><option value="">정하지 않음</option>{placeOptions.map((place) => <option key={place.id} value={place.id}>{place.name}{place.count && place.count > 1 ? ` (${place.count}곳)` : ""}</option>)}</select></label>
                <label className="block text-xs font-semibold text-slate-700">신고 글에서 알아볼 낱말 (쉼표로 구분)<input defaultValue={selected.keywords.join(", ")} key={selected.id} onBlur={(event) => changeSpot(selected.id, { keywords: event.target.value.split(",").map((word) => word.trim()).filter(Boolean).slice(0, MAP_LIMITS.keywords) })} placeholder="예: 2학년 3반, 2-3" className="mt-1 block w-full px-3 py-2 text-sm" /></label>
                <div className="grid grid-cols-2 gap-2">
                  <label className="text-xs font-semibold text-slate-700">가로 (%)<input type="number" min={0} max={100} step={1} value={Math.round(selected.x * 100)} onChange={(event) => changeSpot(selected.id, { x: clamp01(Number(event.target.value) / 100) })} className="mt-1 block w-full px-3 py-2 text-sm" /></label>
                  <label className="text-xs font-semibold text-slate-700">세로 (%)<input type="number" min={0} max={100} step={1} value={Math.round(selected.y * 100)} onChange={(event) => changeSpot(selected.id, { y: clamp01(Number(event.target.value) / 100) })} className="mt-1 block w-full px-3 py-2 text-sm" /></label>
                </div>
                <p className="text-[11px] leading-relaxed text-slate-500">세부 장소나 낱말이 이 위치 하나에만 맞는 신고는 자동으로 이 위치에 이어집니다. 둘 이상에 맞으면 잇지 않습니다.</p>
                <button type="button" onClick={() => removeSpot(selected.id)} className="inline-flex items-center gap-1.5 text-sm font-semibold text-rose-700"><Trash2 className="h-4 w-4" />이 위치 지우기</button>
              </div>
            ) : selected ? (
              <SpotReports spotName={selected.name} info={summary.bySpot.get(selected.id)} matches={summary.matches} reportsById={reportsById} onOpenReport={onOpenReport} onClose={() => setSpotId(null)} />
            ) : null}

            <div className="rounded-2xl border border-slate-200 bg-white">
              <h3 className="border-b border-slate-100 px-4 py-2.5 text-sm font-bold text-slate-900">{floor.label} 위치 {floor.spots.length}곳</h3>
              {floor.spots.length === 0 ? <p className="px-4 py-4 text-xs text-slate-500">찍은 위치가 없습니다.</p> : (
                <ul className="max-h-80 divide-y divide-slate-100 overflow-y-auto">
                  {[...floor.spots].sort((a, b) => (summary.bySpot.get(b.id)?.open ?? 0) - (summary.bySpot.get(a.id)?.open ?? 0) || a.name.localeCompare(b.name, "ko")).map((spot) => {
                    const info = summary.bySpot.get(spot.id);
                    return (
                      <li key={spot.id}>
                        <button type="button" onClick={() => setSpotId(spot.id)} aria-pressed={spot.id === selected?.id} className={`flex w-full items-center gap-2 px-4 py-2 text-left text-sm hover:bg-slate-50 ${spot.id === selected?.id ? "bg-blue-50" : ""}`}>
                          <span className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ring-2 ${TONE[spotTone(info)].dot}`} aria-hidden />
                          <span className="min-w-0 flex-1 truncate text-slate-800">{spot.name}</span>
                          <span className="shrink-0 text-xs tabular-nums text-slate-500">{info ? `${info.open} / ${info.total}건` : "0건"}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              <p className="border-t border-slate-100 px-4 py-2 text-[11px] text-slate-500">처리 중 / 전체 신고</p>
            </div>
          </aside>
        </div>
      )}

      {!editing && (
        <section className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-slate-700">지도 위치에 아직 잇지 못한 신고 <strong className="tabular-nums">{summary.unlinked.length}건</strong> <span className="text-xs text-slate-500">· 지도에 이은 신고 {summary.matches.size}건 (직접 지정 {[...summary.matches.values()].filter((m) => m.how === "manual").length}건)</span></p>
            {summary.unlinked.length > 0 && <button type="button" onClick={() => setShowUnlinked((open) => !open)} aria-expanded={showUnlinked} className="text-sm font-semibold text-blue-700 hover:underline">{showUnlinked ? "접기" : "목록 보기"}</button>}
          </div>
          {showUnlinked && (
            <>
              <p className="mt-1 text-xs text-slate-500">신고를 열어 '학교 지도 위치'에서 직접 고르면 지도에 표시됩니다.</p>
              <ul className="mt-2 divide-y divide-slate-100">
                {summary.unlinked.slice(0, 50).map((report) => (
                  <li key={report.id}><button type="button" onClick={() => onOpenReport(report.id)} className="flex w-full items-center gap-2 py-2 text-left text-sm hover:bg-slate-50"><span className="shrink-0 font-mono text-xs text-slate-500">{report.id}</span><span className="min-w-0 flex-1 truncate">{report.title}</span><span className="hidden shrink-0 truncate text-xs text-slate-500 sm:inline">{reportPlace(report)}</span></button></li>
                ))}
              </ul>
              {summary.unlinked.length > 50 && <p className="mt-1 text-xs text-slate-500">처음 50건만 보여 줍니다.</p>}
            </>
          )}
        </section>
      )}
      {index.size > 0 && !editing && <p className="text-xs text-slate-500">모든 층 위치 {index.size}곳 · 신고 수는 공개 전 검토 중인 신고를 빼고 셉니다.</p>}
    </div>
  );
}

function SpotReports({ spotName, info, matches, reportsById, onOpenReport, onClose }: {
  spotName: string;
  info: SpotSummary | undefined;
  matches: Map<string, { how: "manual" | "auto"; reason: string }>;
  reportsById: Map<string, StaffReport>;
  onOpenReport: (id: string) => void;
  onClose: () => void;
}) {
  const list = (info?.reportIds ?? []).map((id) => reportsById.get(id)).filter((report): report is StaffReport => Boolean(report)).sort((a, b) => Number(a.status === "completed") - Number(b.status === "completed") || b.createdAt.localeCompare(a.createdAt));
  return (
    <div className="rounded-2xl border border-blue-200 bg-white p-4">
      <div className="flex items-start justify-between gap-2">
        <div><h3 className="text-sm font-bold text-slate-900">{spotName}</h3><p className="mt-0.5 text-xs text-slate-500">{info ? `신고 ${info.total}건 · 처리 중 ${info.open}건${info.overdueOpen ? ` · 기한 초과 ${info.overdueOpen}건` : ""}` : "이 위치에 이은 신고가 없습니다."}</p></div>
        <button type="button" onClick={onClose} aria-label="닫기" className="rounded p-1 text-slate-400 hover:text-slate-700"><X className="h-4 w-4" /></button>
      </div>
      {list.length > 0 && (
        <ul className="mt-2 max-h-80 divide-y divide-slate-100 overflow-y-auto">
          {list.map((report) => {
            const sla = computeSla(report);
            const match = matches.get(report.id);
            return (
              <li key={report.id}>
                <button type="button" onClick={() => onOpenReport(report.id)} className="block w-full py-2 text-left hover:bg-slate-50">
                  <span className="block truncate text-sm font-semibold text-slate-900">{report.title}</span>
                  <span className="mt-0.5 block text-xs text-slate-500">{report.id} · {STATUS_MAP[report.status]?.label ?? report.status}{report.status !== "completed" ? <span className={sla.overdue ? " font-bold text-rose-600" : ""}> · {slaLabel(sla)}</span> : null}</span>
                  {match && <span className="mt-0.5 block text-[11px] text-slate-500">{match.how === "manual" ? "직접 지정" : `자동 연결 — ${match.reason}`}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
