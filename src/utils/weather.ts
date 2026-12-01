/**
 * 현황판 날씨 — 순수 로직 (서버와 화면이 같이 쓴다)
 *
 * 날씨는 Open-Meteo(키 없이 쓰는 공개 날씨 API)에서 서버가 받아 온다(/api/weather).
 * 화면은 기기 위치(GPS)를 쓰고, 위치를 허용하지 않았거나 못 잡으면 학교 주소의 시·군으로 받는다.
 * 좌표는 소수 둘째 자리(약 1km)로 줄여서 보내고 저장하지 않는다.
 */

export interface WeatherNow {
  /** 지금 기온 (°C, 소수 첫째 자리) */
  temperature: number;
  /** 체감 온도 */
  apparent: number | null;
  /** WMO 날씨 코드 */
  code: number;
  /** 낮인지 (밤이면 맑음을 달 그림으로) */
  isDay: boolean;
  humidity: number | null;
  /** 바람 (m/s) */
  wind: number | null;
  /** 오늘 최고·최저 기온 */
  max: number | null;
  min: number | null;
  /** 오늘 비·눈 올 확률 (%) */
  rainChance: number | null;
  /** 어느 위치 기준인지 — gps: 이 기기 위치, school: 학교 주소의 시·군 */
  source: "gps" | "school";
  /** 학교 주소 기준일 때 도시 이름 (예: 의정부) */
  place: string | null;
  /** 날씨 자료 시각 */
  observedAt: string;
}

export type WeatherKind = "clear" | "partly" | "cloudy" | "fog" | "drizzle" | "rain" | "snow" | "storm";

/** WMO 날씨 코드 → 한국어 이름과 그림 종류 */
export function describeWeather(code: number): { label: string; kind: WeatherKind } {
  if (code === 0) return { label: "맑음", kind: "clear" };
  if (code === 1) return { label: "대체로 맑음", kind: "partly" };
  if (code === 2) return { label: "구름 조금", kind: "partly" };
  if (code === 3) return { label: "흐림", kind: "cloudy" };
  if (code === 45 || code === 48) return { label: "안개", kind: "fog" };
  if (code >= 51 && code <= 57) return { label: "이슬비", kind: "drizzle" };
  if (code === 61 || code === 80) return { label: "약한 비", kind: "rain" };
  if (code === 63 || code === 81) return { label: "비", kind: "rain" };
  if (code === 65 || code === 82) return { label: "강한 비", kind: "rain" };
  if (code === 66 || code === 67) return { label: "어는 비", kind: "rain" };
  if (code === 71 || code === 85) return { label: "약한 눈", kind: "snow" };
  if (code === 73 || code === 77) return { label: "눈", kind: "snow" };
  if (code === 75 || code === 86) return { label: "많은 눈", kind: "snow" };
  if (code === 95) return { label: "뇌우", kind: "storm" };
  if (code === 96 || code === 99) return { label: "우박 동반 뇌우", kind: "storm" };
  return { label: "날씨 정보", kind: "cloudy" };
}

/** 좌표 검사 + 약 1km 단위로 줄이기. 틀리면 null */
export function roundCoordinates(lat: unknown, lon: unknown): { lat: number; lon: number } | null {
  const la = Number(lat);
  const lo = Number(lon);
  if (!Number.isFinite(la) || !Number.isFinite(lo) || la < -90 || la > 90 || lo < -180 || lo > 180) return null;
  return { lat: Math.round(la * 100) / 100, lon: Math.round(lo * 100) / 100 };
}

const CITY_TOKEN = /^(.+?)(특별자치시|특별시|광역시|시|군)$/;

/**
 * 학교 주소에서 날씨를 찾을 도시 이름. "경기도 의정부시 호국로 …" → "의정부", "서울특별시 강남구 …" → "서울".
 * 시·군이 없으면 null.
 */
export function cityFromAddress(address: string | null | undefined): string | null {
  return addressPlace(address)?.city ?? null;
}

/**
 * 지명 검색에 쓸 값. 이름만("광명")으로 찾으면 다른 도의 같은 이름 마을이 먼저 나오므로
 * 시·군 이름 전체("광명시")로 먼저 찾고, 결과의 시·도(admin1)가 주소의 시·도와 같은 것만 쓴다.
 */
export function addressPlace(address: string | null | undefined): { city: string; queries: string[]; region: string | null } | null {
  const tokens = (address ?? "").split(/\s+/).filter(Boolean);
  const region = tokens[0] && /(도|특별시|광역시|특별자치시)$/.test(tokens[0]) ? tokens[0] : null;
  for (const token of tokens) {
    const match = CITY_TOKEN.exec(token);
    if (match && !/도$/.test(token)) return { city: match[1], queries: [token, match[1]], region };
  }
  return null;
}

/** 시·도 이름을 짧은 꼴로 — "경상남도"→"경남", "강원특별자치도"→"강원", "서울특별시"→"서울", "경기도"→"경기" */
function regionKey(name: string): string {
  const base = name.trim().replace(/(특별자치도|특별자치시|특별시|광역시|도)$/, "");
  return base.length === 3 ? base[0] + base[2] : base;
}

/** 지명 검색 결과의 시·도가 주소의 시·도와 같은지 ("경상남도" 와 "경남" 같은 줄임도 같게 본다) */
export function sameRegion(admin1: string | null | undefined, region: string | null): boolean {
  if (!region) return true;
  if (!admin1) return false;
  return regionKey(admin1) === regionKey(region);
}
