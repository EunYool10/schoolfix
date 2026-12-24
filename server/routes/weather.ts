/**
 * 현황판 날씨 라우트 — server.ts 에서 옮겼다. 바깥 날씨 서비스만 부르고 저장소는 쓰지 않는다.
 */

import { rateLimit, safeError } from "../api/serverSecurity";
import { addressPlace, roundCoordinates, sameRegion, type WeatherNow } from "../../src/utils/weather";
import { kstToday } from "../../src/utils/plannedDate";
import type { RouteContext } from "./context";

// ---------------------------------------------------------------------------
// 현황판 날씨 (weather.ts) — Open-Meteo(키 없는 공개 날씨 API)를 서버가 대신 불러 10분 동안 기억한다.
// 브라우저가 바깥 주소로 직접 요청하지 않으니 CSP(connect-src 'self')는 그대로 둔다.
// 좌표는 약 1km 단위로 줄여서 보내고, 날씨 결과만 메모리에 잠깐 둔다(저장소에 남기지 않는다).
// ---------------------------------------------------------------------------

const WEATHER_API_URL = process.env.WEATHER_API_URL?.trim() || "https://api.open-meteo.com/v1/forecast";
const GEOCODING_API_URL = process.env.GEOCODING_API_URL?.trim() || "https://geocoding-api.open-meteo.com/v1/search";
const WEATHER_TTL_MS = 10 * 60 * 1000;
const weatherCache = new Map<string, { at: number; data: WeatherNow }>();
/** 도시 이름 → 좌표. 학교 주소는 잘 바뀌지 않으니 서버가 떠 있는 동안 기억한다(못 찾은 것도). */
const cityCache = new Map<string, { lat: number; lon: number } | null>();

/**
 * Open-Meteo 무료 API 는 IP 마다 하루 호출 수를 제한하는데, Render 처럼 여러 서비스가 IP 를 나눠 쓰면
 * 다른 서비스 몫까지 세어져 막힐 수 있다. 그때는 노르웨이 기상청(met.no)·OpenStreetMap(Nominatim)으로 넘어간다.
 * 두 곳 모두 앱을 알아볼 수 있는 User-Agent 를 요구한다.
 */
const METNO_API_URL = process.env.METNO_API_URL?.trim() || "https://api.met.no/weatherapi/locationforecast/2.0/complete";
const NOMINATIM_API_URL = process.env.NOMINATIM_API_URL?.trim() || "https://nominatim.openstreetmap.org/search";
const WEATHER_USER_AGENT = `SchoolFix/1.0 (${process.env.PUBLIC_BASE_URL?.trim() || "https://schoolfix.onrender.com"})`;
/** 마지막으로 날씨를 못 받은 이유 — /api/health 에서 원인을 보게 한다. */
let weatherProblem: { provider: string; message: string; at: string } | null = null;

async function fetchJson(url: string): Promise<any> {
  const res = await fetch(url, { signal: AbortSignal.timeout(6000), headers: { "User-Agent": WEATHER_USER_AGENT, Accept: "application/json" } });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text().catch(() => "")).slice(0, 120)}`);
  return res.json();
}

function noteWeatherProblem(provider: string, err: unknown) {
  weatherProblem = { provider, message: err instanceof Error ? err.message : String(err), at: new Date().toISOString() };
  console.error(`[weather] ${provider} 실패:`, weatherProblem.message);
}

/** met.no 날씨 기호 → WMO 날씨 코드 (화면은 WMO 코드로 이름·그림을 정한다) */
function metSymbolCode(symbol: string): number {
  const s = symbol.replace(/_(day|night|polartwilight)$/, "");
  if (s === "clearsky") return 0;
  if (s === "fair") return 1;
  if (s === "partlycloudy") return 2;
  if (s === "fog") return 45;
  if (s.includes("thunder")) return 95;
  if (s.includes("snow")) return s.startsWith("light") ? 71 : s.startsWith("heavy") ? 75 : 73;
  if (s.includes("sleet")) return 66;
  if (s.includes("rain")) return s.startsWith("light") ? 61 : s.startsWith("heavy") ? 65 : 63;
  return 3;
}

async function metNoWeather(lat: number, lon: number, source: WeatherNow["source"], place: string | null): Promise<WeatherNow> {
  const json = await fetchJson(`${METNO_API_URL}?lat=${lat}&lon=${lon}`);
  const series: any[] = Array.isArray(json?.properties?.timeseries) ? json.properties.timeseries : [];
  const first = series[0]?.data ?? {};
  const details = first.instant?.details ?? {};
  const temperature = num(details.air_temperature);
  if (temperature === null) throw new Error("met.no 응답 형식이 다릅니다.");
  const symbol: string = first.next_1_hours?.summary?.symbol_code ?? first.next_6_hours?.summary?.symbol_code ?? "cloudy";
  const today = kstToday();
  const todays = series.filter((entry) => typeof entry?.time === "string" && kstToday(Date.parse(entry.time)) === today)
    .map((entry) => entry.data?.instant?.details?.air_temperature).filter((value): value is number => typeof value === "number");
  const chances = series.slice(0, 12).map((entry) => entry.data?.next_1_hours?.details?.probability_of_precipitation).filter((value): value is number => typeof value === "number");
  const hour = new Date(Date.now() + 9 * 60 * 60 * 1000).getUTCHours();
  return {
    temperature,
    apparent: num(details.apparent_air_temperature),
    code: metSymbolCode(symbol),
    isDay: symbol.endsWith("_night") ? false : symbol.endsWith("_day") ? true : hour >= 6 && hour < 18,
    humidity: num(details.relative_humidity),
    wind: num(details.wind_speed),
    max: todays.length ? num(Math.max(...todays)) : null,
    min: todays.length ? num(Math.min(...todays)) : null,
    rainChance: chances.length ? num(Math.max(...chances)) : null,
    source,
    place,
    observedAt: typeof series[0]?.time === "string" ? series[0].time : new Date().toISOString(),
  };
}

async function nominatimCoordinates(place: NonNullable<ReturnType<typeof addressPlace>>): Promise<{ lat: number; lon: number } | null> {
  const json = await fetchJson(`${NOMINATIM_API_URL}?q=${encodeURIComponent([place.queries[0], place.region].filter(Boolean).join(" "))}&countrycodes=kr&format=json&limit=5&accept-language=ko`);
  const list: Array<{ lat?: string; lon?: string; display_name?: string }> = Array.isArray(json) ? json : [];
  const best = list.find((item) => !place.region || (item.display_name ?? "").includes(place.region)) ?? null;
  return best ? roundCoordinates(best.lat, best.lon) : null;
}

/**
 * 학교 주소 → 좌표. "광명시" 처럼 시·군 이름 전체로 먼저 찾고, 주소의 시·도와 같은 결과만 쓴다.
 * 이름만으로 찾으면 다른 도의 같은 이름 마을(예: 전남 장흥군 광명)이 먼저 나오기 때문이다. 못 찾으면 null.
 */
async function cityCoordinates(place: NonNullable<ReturnType<typeof addressPlace>>): Promise<{ lat: number; lon: number } | null> {
  const key = `${place.region ?? ""}|${place.queries[0]}`;
  if (cityCache.has(key)) return cityCache.get(key) ?? null;
  let coords: { lat: number; lon: number } | null = null;
  try {
    for (const query of place.queries) {
      const json = await fetchJson(`${GEOCODING_API_URL}?name=${encodeURIComponent(query)}&count=10&language=ko&countryCode=KR`);
      const results: Array<{ name?: string; admin1?: string; latitude?: number; longitude?: number }> = Array.isArray(json?.results) ? json.results : [];
      const best = results.find((item) => sameRegion(item.admin1, place.region) && typeof item.name === "string" && item.name.startsWith(place.city));
      coords = best ? roundCoordinates(best.latitude, best.longitude) : null;
      if (coords) break;
    }
  } catch (err) {
    noteWeatherProblem("open-meteo 지명", err);
  }
  // Open-Meteo 가 막혔거나 못 찾으면 OpenStreetMap 으로 한 번 더 찾는다.
  if (!coords) coords = await nominatimCoordinates(place).catch((err) => { noteWeatherProblem("nominatim", err); return null; });
  // 못 찾은 것도 기억하되, 바깥 서비스가 막혀서 못 찾은 경우까지 영원히 기억하지 않게 찾았을 때만 남긴다.
  if (coords) cityCache.set(key, coords);
  return coords;
}

const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? Math.round(value * 10) / 10 : null);

async function weatherAt(lat: number, lon: number, source: WeatherNow["source"], place: string | null): Promise<WeatherNow> {
  const key = `${source}:${lat},${lon}`;
  const cached = weatherCache.get(key);
  if (cached && Date.now() - cached.at < WEATHER_TTL_MS) return cached.data;
  const params = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    current: "temperature_2m,apparent_temperature,weather_code,relative_humidity_2m,wind_speed_10m,is_day",
    daily: "temperature_2m_max,temperature_2m_min,precipitation_probability_max",
    timezone: "Asia/Seoul",
    forecast_days: "1",
    wind_speed_unit: "ms",
  });
  let json: any;
  try {
    json = await fetchJson(`${WEATHER_API_URL}?${params}`);
    if (typeof json?.current?.temperature_2m !== "number" || typeof json?.current?.weather_code !== "number") throw new Error("응답 형식이 다릅니다.");
  } catch (err) {
    noteWeatherProblem("open-meteo", err);
    const fallback = await metNoWeather(lat, lon, source, place).catch((metErr) => { noteWeatherProblem("met.no", metErr); throw metErr; });
    weatherCache.set(key, { at: Date.now(), data: fallback });
    return fallback;
  }
  const current = json.current;
  const temperature = num(current.temperature_2m) as number;
  const data: WeatherNow = {
    temperature,
    apparent: num(current.apparent_temperature),
    code: current.weather_code,
    isDay: current.is_day !== 0,
    humidity: num(current.relative_humidity_2m),
    wind: num(current.wind_speed_10m),
    max: num(json?.daily?.temperature_2m_max?.[0]),
    min: num(json?.daily?.temperature_2m_min?.[0]),
    rainChance: num(json?.daily?.precipitation_probability_max?.[0]),
    source,
    place,
    observedAt: typeof current.time === "string" ? current.time : new Date().toISOString(),
  };
  if (weatherCache.size > 500) weatherCache.clear();
  weatherCache.set(key, { at: Date.now(), data });
  return data;
}

/** 마지막으로 날씨를 못 받은 이유 (/api/health 가 보여 준다) */
export function lastWeatherProblem() {
  return weatherProblem;
}

export function registerWeatherRoutes({ app, findSchool }: Pick<RouteContext, "app" | "findSchool">) {
  /**
   * 현황판 날씨. lat·lon 이 있으면 그 위치(기기 GPS), 없으면 schoolId 학교 주소의 시·군 날씨.
   * 공개 화면이 1분마다 부르지 않도록 화면은 15분마다만 부른다.
   */
  app.get("/api/weather", rateLimit("weather", { windowMs: 10 * 60 * 1000, max: 60, message: "날씨를 너무 자주 불렀습니다. 잠시 후 다시 시도해주세요." }), async (req, res) => {
    let target: { lat: number; lon: number; source: WeatherNow["source"]; place: string | null };
    if (req.query.lat !== undefined || req.query.lon !== undefined) {
      const coords = roundCoordinates(req.query.lat, req.query.lon);
      if (!coords) return safeError(res, 400, "위치 값이 올바르지 않습니다.");
      target = { ...coords, source: "gps", place: null };
    } else {
      const school = findSchool(req.query.schoolId);
      if (!school) return safeError(res, 404, "지원 중인 학교를 찾을 수 없습니다.");
      const place = addressPlace(school.address);
      if (!place) return safeError(res, 404, "학교 주소로 날씨 위치를 찾지 못했습니다.");
      let coords: { lat: number; lon: number } | null;
      try {
        coords = await cityCoordinates(place);
      } catch (err) {
        return safeError(res, 502, "날씨를 불러오지 못했습니다.", err);
      }
      if (!coords) return safeError(res, 404, "학교 주소로 날씨 위치를 찾지 못했습니다.");
      target = { ...coords, source: "school", place: place.city };
    }
    try {
      const data = await weatherAt(target.lat, target.lon, target.source, target.place);
      res.setHeader("Cache-Control", "private, max-age=300");
      return res.json({ ok: true, data });
    } catch (err) {
      return safeError(res, 502, "날씨를 불러오지 못했습니다.", err);
    }
  });
}
