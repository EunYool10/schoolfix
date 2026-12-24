import { useCallback, useEffect, useMemo, useState } from "react";
import type { FacilityMap } from "../../utils/facilityMap";
import type { WorkOrder } from "../../utils/maintenance";

/** 서버가 주는 사진 — 도면·수리 사진은 그 학교 운영진·교사만 열 수 있는 주소다 */
export interface PhotoView {
  url: string;
  name: string | null;
  size: number;
}

export type ClientMap = FacilityMap<PhotoView>;
export type ClientWorkOrder = WorkOrder<PhotoView>;

/** 학교 세부 장소 (학교 장소 목록) */
export interface SchoolPlace {
  id: string;
  type: string;
  name: string;
  count: number | null;
}

/** GET /api/staff/facility */
export interface FacilityData {
  map: ClientMap;
  workOrders: ClientWorkOrder[];
  /** 지도 구조를 고칠 수 있는지 (운영진만) */
  canEditMap: boolean;
  locations: { types: string[]; places: SchoolPlace[] };
}

export type LoadState = { status: "loading" } | { status: "ready" } | { status: "error"; message: string; denied: boolean };

/** 서버 오류를 화면 문구와 상태 코드로 */
export class RequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** JSON 요청 — 실패하면 서버가 준 한국어 문구로 RequestError 를 던진다. */
export async function requestJson<T = Record<string, unknown>>(url: string, init: RequestInit = {}, fallback = "요청을 처리하지 못했습니다."): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, headers: { ...(init.body ? { "Content-Type": "application/json" } : {}), ...(init.headers ?? {}) } });
  } catch {
    throw new RequestError("서버에 연결하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 시도해주세요.", 0);
  }
  let json: (T & { ok?: boolean; error?: string }) | null = null;
  try { json = await res.json(); } catch { json = null; }
  if (!res.ok || !json?.ok) throw new RequestError(json?.error || fallback, res.status);
  return json;
}

export const errorText = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);
export const isDenied = (err: unknown) => err instanceof RequestError && (err.status === 401 || err.status === 403);

/**
 * 학교 지도 · 수리 작업 · 학교 장소 목록 — 로그인할 때 한 번 받고, 고친 뒤에는 서버가 돌려준 값으로 바로 바꾼다.
 * 현황·지도·수리 작업·시설 분석·신고 상세가 같은 값을 나눠 쓴다(같은 내용을 여러 번 받지 않게).
 */
export function useFacilityData(schoolId: string, enabled: boolean) {
  const [data, setData] = useState<FacilityData | null>(null);
  const [state, setState] = useState<LoadState>({ status: "loading" });

  const reload = useCallback(async () => {
    try {
      const json = await requestJson<FacilityData & { ok: boolean }>(`/api/staff/facility?schoolId=${encodeURIComponent(schoolId)}`, {}, "학교 지도와 수리 작업을 불러오지 못했습니다.");
      setData({ map: json.map, workOrders: Array.isArray(json.workOrders) ? json.workOrders : [], canEditMap: Boolean(json.canEditMap), locations: json.locations ?? { types: [], places: [] } });
      setState({ status: "ready" });
    } catch (err) {
      setState({ status: "error", message: errorText(err, "학교 지도와 수리 작업을 불러오지 못했습니다."), denied: isDenied(err) });
    }
  }, [schoolId]);

  useEffect(() => {
    if (!enabled) { setData(null); setState({ status: "loading" }); return; }
    setState({ status: "loading" });
    void reload();
  }, [enabled, reload]);

  const setMap = useCallback((map: ClientMap) => setData((current) => (current ? { ...current, map } : current)), []);
  const putOrder = useCallback((order: ClientWorkOrder) => setData((current) => {
    if (!current) return current;
    const exists = current.workOrders.some((item) => item.id === order.id);
    return { ...current, workOrders: exists ? current.workOrders.map((item) => (item.id === order.id ? order : item)) : [order, ...current.workOrders] };
  }), []);
  const dropOrder = useCallback((id: string) => setData((current) => (current ? { ...current, workOrders: current.workOrders.filter((item) => item.id !== id) } : current)), []);

  /** 방이 여러 개인 세부 장소 (보통교실 23칸처럼) — 세부 위치를 안 적은 신고끼리 같은 곳으로 묶지 않는다 */
  const multiRoomLocationIds = useMemo(() => new Set((data?.locations.places ?? []).filter((place) => (place.count ?? 1) > 1).map((place) => place.id)), [data]);

  return { data, state, reload, setMap, putOrder, dropOrder, multiRoomLocationIds };
}

export type FacilityStore = ReturnType<typeof useFacilityData>;
