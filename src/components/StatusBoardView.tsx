import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Cloud, CloudDrizzle, CloudFog, CloudLightning, CloudMoon, CloudRain, CloudSnow, CloudSun, Maximize, Moon, Sun, X } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { STATUS_MAP, type SchoolReport } from "../types";
import { fixedInText, summarizeBoard, type AllSchoolsBoard, type BoardReport, type BoardSummary } from "../utils/statusBoard";
import { noticeActive, type PublicNotice } from "../utils/notices";
import { formatPlannedDate } from "../utils/plannedDate";
import { describeWeather, roundCoordinates, type WeatherKind, type WeatherNow } from "../utils/weather";

/** 날씨를 다시 받아오는 간격 (서버도 10분 동안 같은 값을 준다) */
const WEATHER_REFRESH_MS = 15 * 60 * 1000;

const WEATHER_ICON: Record<WeatherKind, [LucideIcon, LucideIcon]> = {
  clear: [Sun, Moon],
  partly: [CloudSun, CloudMoon],
  cloudy: [Cloud, Cloud],
  fog: [CloudFog, CloudFog],
  drizzle: [CloudDrizzle, CloudDrizzle],
  rain: [CloudRain, CloudRain],
  snow: [CloudSnow, CloudSnow],
  storm: [CloudLightning, CloudLightning],
};

/** 초까지 보이는 시계. 매초 정각에 맞춰 바꾼다(현황판 전체를 매초 다시 그리지 않게 따로 둔다). */
function BoardClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let timer = 0;
    const tick = () => {
      setNow(Date.now());
      timer = window.setTimeout(tick, 1000 - (Date.now() % 1000) + 5);
    };
    timer = window.setTimeout(tick, 1000 - (Date.now() % 1000) + 5);
    return () => window.clearTimeout(timer);
  }, []);
  const clock = new Date(now);
  return (
    <div className="min-w-0 pl-4 sm:pl-8" aria-label="지금 시각">
      <p className={BIG_LINE}><span className="whitespace-nowrap tabular-nums">{clock.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span></p>
      <p className={SMALL_LINE}>{clock.toLocaleDateString("ko-KR", { month: "long", day: "numeric", weekday: "long" })}</p>
    </div>
  );
}

/** 날씨·시계가 같은 높이·같은 글씨로 마주 보게 쓰는 두 줄 */
const BIG_LINE = "flex h-9 items-center gap-1.5 font-display text-xl leading-none sm:h-16 sm:gap-3 sm:text-5xl";
const SMALL_LINE = "mt-1.5 text-xs leading-snug text-slate-500 sm:mt-2 sm:truncate sm:text-lg";

/**
 * 날씨 — 먼저 학교 주소의 시·군 날씨를 보여 주고, 이 기기의 위치(GPS)를 허용하면 그 위치 날씨로 바꾼다.
 * TV 처럼 위치 허용을 누를 사람이 없어도 학교 주소 날씨는 나온다.
 */
function BoardWeather({ schoolId }: { schoolId: string }) {
  const [weather, setWeather] = useState<WeatherNow | null>(null);
  const [failed, setFailed] = useState(false);
  const coordsRef = useRef<{ lat: number; lon: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const coords = coordsRef.current;
      const query = coords ? `lat=${coords.lat}&lon=${coords.lon}` : `schoolId=${encodeURIComponent(schoolId)}`;
      try {
        const res = await fetch(`/api/weather?${query}`);
        const json = await res.json();
        if (cancelled) return;
        if (res.ok && json.ok) { setWeather(json.data); setFailed(false); }
        else setFailed(true);
      } catch {
        if (!cancelled) setFailed(true);
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), WEATHER_REFRESH_MS);
    if (typeof navigator !== "undefined" && "geolocation" in navigator) {
      navigator.geolocation.getCurrentPosition(
        (position) => {
          coordsRef.current = roundCoordinates(position.coords.latitude, position.coords.longitude);
          if (!cancelled && coordsRef.current) void load();
        },
        () => undefined, // 허용하지 않았거나 못 잡으면 학교 주소 날씨를 그대로 둔다.
        { enableHighAccuracy: false, timeout: 15000, maximumAge: 30 * 60 * 1000 },
      );
    }
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [schoolId]);

  if (!weather) {
    return (
      <div className="min-w-0 pr-4 sm:pr-8" aria-label="지금 날씨">
        <p className={`${BIG_LINE} text-slate-300`}>-<span className="font-sans">°</span></p>
        <p className={SMALL_LINE}>{failed ? "날씨를 불러오지 못했어요" : "날씨 불러오는 중…"}</p>
      </div>
    );
  }
  const { label, kind } = describeWeather(weather.code);
  const Icon = WEATHER_ICON[kind][weather.isDay ? 0 : 1];
  const detail = [
    weather.max !== null && weather.min !== null ? `${Math.round(weather.max)}° / ${Math.round(weather.min)}°` : "",
    weather.rainChance !== null ? `강수 ${Math.round(weather.rainChance)}%` : "",
    weather.source === "gps" ? "이 화면 위치" : `${weather.place ?? "학교"} 기준`,
  ].filter(Boolean).join(" · ");
  return (
    <div className="min-w-0 pr-4 sm:pr-8" aria-label="지금 날씨">
      <p className={BIG_LINE} title={weather.apparent !== null ? `체감 ${Math.round(weather.apparent)}°` : undefined}>
        <Icon className="h-6 w-6 shrink-0 text-slate-700 sm:h-11 sm:w-11" strokeWidth={1.75} aria-hidden="true" />
        {/* 큰 글씨 글꼴에는 ° 기호가 없어 기본 글꼴로 따로 쓴다 */}
        <span className="whitespace-nowrap tabular-nums">{Math.round(weather.temperature)}<span className="font-sans font-bold">°</span></span>
        <span className="whitespace-nowrap font-sans text-sm font-bold sm:text-3xl">{label}</span>
      </p>
      <p className={SMALL_LINE}>{detail}</p>
    </div>
  );
}

/** 현황판이 목록을 다시 받아오는 간격 */
const REFRESH_MS = 60 * 1000;

const place = (r: BoardReport) => [r.locationType || r.location, r.locationDetail].filter(Boolean).join(" · ");

interface LayoutProps<T extends BoardReport> {
  title: string;
  /** 위치를 허용하지 않은 기기에서 날씨 기준이 되는 학교 */
  weatherSchoolId: string;
  board: Omit<BoardSummary<T>, "month"> & { month: string };
  /** 제목 아래에 적을 장소 */
  placeOf: (report: T) => string;
  syncedAt: number;
  onExit: () => void;
  /** "지금 고치고 있는 곳" 아래에 붙일 내용 */
  children?: ReactNode;
}

/** 현황판 한 화면 — 학교 한 곳(StatusBoardView)과 전체 학교(AllSchoolsBoardView)가 같은 틀을 쓴다. */
function BoardLayout<T extends BoardReport>({ title, weatherSchoolId, board, placeOf, syncedAt, onExit, children }: LayoutProps<T>) {
  const host = typeof window !== "undefined" ? window.location.host : "";
  const month = Number(board.month.slice(5));

  const goFullscreen = () => {
    const el = document.documentElement;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void el.requestFullscreen?.().catch(() => undefined);
  };

  const numbers: Array<[string, string, string]> = [
    [`${month}월에 들어온 신고`, String(board.received), "건"],
    [`${month}월에 고친 곳`, String(board.fixed), "곳"],
    ["고치는 데 걸린 시간", board.avgDays === null ? "-" : board.avgDays < 1 ? "1" : String(board.avgDays), board.avgDays === null ? "" : board.avgDays < 1 ? "일 안 (평균)" : "일 (평균)"],
    ["지금 처리 중", String(board.open), "건"],
  ];

  return (
    <div className="min-h-screen bg-white px-5 py-6 text-slate-900 sm:px-10 sm:py-9">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <p className="font-hand text-2xl leading-none text-blue-600">SchoolFix</p>
          <h1 className="mt-2 break-keep font-display text-3xl leading-tight sm:text-5xl">{title}</h1>
        </div>
        {/* 날씨와 시계는 같은 두 줄 모양으로 세로줄을 사이에 두고 마주 본다 */}
        <div className="grid w-full grid-cols-2 divide-x divide-slate-200 sm:w-auto">
          <BoardWeather schoolId={weatherSchoolId} />
          <BoardClock />
        </div>
      </header>

      <dl className="grid grid-cols-2 gap-x-8 border-b border-slate-200 lg:grid-cols-4">
        {numbers.map(([label, value, unit]) => (
          <div key={label} className="py-6">
            <dt className="text-sm font-semibold text-slate-500 sm:text-lg">{label}</dt>
            <dd className="mt-1 flex items-baseline gap-1.5">
              <span className="font-display text-5xl tabular-nums sm:text-7xl">{value}</span>
              <span className="whitespace-nowrap text-base text-slate-500 sm:text-xl">{unit}</span>
            </dd>
          </div>
        ))}
      </dl>

      <div className="grid gap-10 pt-7 lg:grid-cols-2">
        <section aria-label="최근 고친 곳">
          <h2 className="text-lg font-bold sm:text-2xl">최근 고친 곳</h2>
          {board.recentFixed.length === 0 ? <p className="mt-3 text-slate-500 sm:text-lg">아직 고친 곳이 없어요.</p> : (
            <ul className="mt-3 divide-y divide-slate-100">
              {board.recentFixed.map((r) => (
                <li key={r.id} className="flex items-center gap-4 py-3">
                  {r.resolutionPhotos?.[0] && <img src={r.resolutionPhotos[0].url} alt="" className="h-14 w-20 shrink-0 rounded-lg object-cover sm:h-16 sm:w-24" />}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-base font-bold sm:text-xl">{r.title || `${r.location} ${r.category}`}</p>
                    <p className="truncate text-sm text-slate-500 sm:text-base">{placeOf(r)}</p>
                  </div>
                  <p className="shrink-0 text-right text-sm sm:text-base">
                    <span className="block font-semibold text-emerald-700">{fixedInText(r.createdAt, r.completedAt as string)}</span>
                    <span className="text-slate-500">{new Date(r.completedAt as string).toLocaleDateString("ko-KR", { month: "numeric", day: "numeric" })}</span>
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-label="지금 고치고 있는 곳">
          <h2 className="text-lg font-bold sm:text-2xl">지금 고치고 있는 곳</h2>
          {board.working.length === 0 ? <p className="mt-3 text-slate-500 sm:text-lg">처리 중인 신고가 없어요.</p> : (
            <ul className="mt-3 divide-y divide-slate-100">
              {board.working.map((r) => {
                const status = STATUS_MAP[r.status as keyof typeof STATUS_MAP];
                return (
                  <li key={r.id} className="flex items-center gap-4 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-base font-bold sm:text-xl">{r.title || `${r.location} ${r.category}`}</p>
                      <p className="truncate text-sm text-slate-500 sm:text-base">{placeOf(r)}{(r.meTooCount ?? 0) > 0 ? ` · 같이 겪은 학생 ${r.meTooCount}명` : ""}</p>
                    </div>
                    <p className="shrink-0 text-right text-sm sm:text-base">
                      <span className={`block font-semibold ${status?.textColor ?? "text-slate-700"}`}>{status?.label ?? r.status}</span>
                      {r.plannedDate && <span className="text-slate-600">{formatPlannedDate(r.plannedDate)}쯤</span>}
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
          {children}
        </section>
      </div>

      <footer className="mt-10 flex flex-wrap items-end justify-between gap-3 border-t border-slate-200 pt-5 text-sm text-slate-500 sm:text-lg">
        <p>고장 난 곳을 보면 휴대폰으로 <strong className="text-slate-900">{host}</strong> 에서 알려 주세요. 이름 없이 익명으로 신고할 수 있어요.</p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <p className="tabular-nums">1분마다 새로고침 · 마지막 {new Date(syncedAt).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })}</p>
          <span className="flex gap-1 print:hidden">
            <button type="button" onClick={goFullscreen} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><Maximize className="h-4 w-4" />전체 화면</button>
            <button type="button" onClick={onExit} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X className="h-4 w-4" />닫기</button>
          </span>
        </div>
      </footer>
    </div>
  );
}

interface Props {
  schoolId: string;
  schoolName: string;
  /** 공개 목록 (학교만 보는 신고·보류 신고는 없다) */
  reports: SchoolReport[];
  notices: PublicNotice[];
  onRefresh: () => void;
  onExit: () => void;
}

/**
 * 공개 현황판 — 학교 현관 TV나 게시판 모니터에 띄워 두는 화면.
 * 이번 달 접수·고친 곳·평균 처리 기간과 최근 고친 곳, 지금 고치고 있는 곳, 학교가 알고 있는 문제를 크게 보여 준다.
 * 1분마다 새로 받아오고, 주소(/?view=board&school=…)를 그대로 열어 두면 된다.
 */
export function StatusBoardView({ schoolId, schoolName, reports, notices, onRefresh, onExit }: Props) {
  /** 숫자 계산 기준 시각 (이번 달 경계용 — 30초마다면 충분하다. 시계는 BoardClock 이 따로 매초 바꾼다) */
  const [now, setNow] = useState(() => Date.now());
  const [syncedAt, setSyncedAt] = useState(() => Date.now());

  useEffect(() => {
    const clock = window.setInterval(() => setNow(Date.now()), 30 * 1000);
    const refresh = window.setInterval(() => { onRefresh(); setSyncedAt(Date.now()); }, REFRESH_MS);
    return () => { window.clearInterval(clock); window.clearInterval(refresh); };
  }, [onRefresh]);

  const board = useMemo(() => summarizeBoard(reports, now), [reports, now]);
  const activeNotices = notices.filter((item) => noticeActive(item)).slice(0, 4);

  return (
    <BoardLayout title={`${schoolName} 시설 신고 현황`} weatherSchoolId={schoolId} board={board} placeOf={place} syncedAt={syncedAt} onExit={onExit}>
      {activeNotices.length > 0 && (
        <div className="mt-8">
          <h2 className="text-lg font-bold sm:text-2xl">학교에서 알고 있는 문제</h2>
          <ul className="mt-3 space-y-2">
            {activeNotices.map((item) => (
              <li key={item.id} className="border-l-4 border-blue-300 pl-3">
                <p className="text-sm font-semibold text-blue-800 sm:text-base">{[item.locationType ?? "학교 전체", item.place].filter(Boolean).join(" · ")}{item.until ? ` · ${formatPlannedDate(item.until)}까지` : ""}</p>
                <p className="text-base sm:text-lg">{item.text}</p>
              </li>
            ))}
          </ul>
        </div>
      )}
    </BoardLayout>
  );
}

/** 학교별 표에 한 번에 보여 줄 학교 수 */
const SCHOOL_ROWS = 8;

/**
 * 전체 학교 현황판 — 지원하는 모든 학교의 공개 신고를 한 화면에 모아 보여 준다 (/?view=board&school=all).
 * 숫자와 목록은 서버가 계산한 GET /api/board 를 1분마다 받아 쓴다.
 */
export function AllSchoolsBoardView({ weatherSchoolId, onExit }: { weatherSchoolId: string; onExit: () => void }) {
  const [board, setBoard] = useState<AllSchoolsBoard | null>(null);
  const [syncedAt, setSyncedAt] = useState(() => Date.now());
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch("/api/board");
        const json = await res.json();
        if (cancelled) return;
        if (!res.ok || !json.ok) { setFailed(true); return; }
        setBoard(json.data);
        setSyncedAt(Date.now());
        setFailed(false);
      } catch {
        if (!cancelled) setFailed(true);
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, []);

  if (!board) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-white px-5 text-center text-lg text-slate-500">
        {failed ? "현황을 불러오지 못했어요. 1분 뒤에 다시 시도합니다." : "전체 학교 현황을 불러오는 중…"}
      </div>
    );
  }

  const busy = board.schools.filter((school) => school.open + school.received + school.fixed > 0);
  const rows = busy.slice(0, SCHOOL_ROWS);
  const month = Number(board.month.slice(5));

  return (
    <BoardLayout title="전체 학교 시설 신고 현황" weatherSchoolId={weatherSchoolId} board={board} placeOf={(r) => `${r.schoolName} · ${place(r)}`} syncedAt={syncedAt} onExit={onExit}>
      <div className="mt-8">
        <h2 className="text-lg font-bold sm:text-2xl">학교별</h2>
        {rows.length > 0 && (
          <table className="mt-2 w-full text-left text-sm sm:text-lg">
            <thead>
              <tr className="border-b border-slate-200 text-xs text-slate-500 sm:text-base">
                <th className="py-2 font-semibold">학교</th>
                <th className="py-2 pl-3 text-right font-semibold">{month}월 신고</th>
                <th className="py-2 pl-3 text-right font-semibold">{month}월 고침</th>
                <th className="py-2 pl-3 text-right font-semibold">처리 중</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((school) => (
                <tr key={school.id}>
                  <td className="break-keep py-2 font-semibold">{school.name}</td>
                  <td className="py-2 pl-3 text-right tabular-nums">{school.received}</td>
                  <td className="py-2 pl-3 text-right tabular-nums">{school.fixed}</td>
                  <td className="py-2 pl-3 text-right font-bold tabular-nums">{school.open}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="mt-2 text-sm text-slate-500 sm:text-base">
          지원 학교 {board.schools.length}곳{busy.length > rows.length ? ` · 표에 없는 ${busy.length - rows.length}곳에도 신고가 있어요` : busy.length < board.schools.length ? ` · 나머지 ${board.schools.length - busy.length}곳은 이번 달 신고와 처리 중인 신고가 없어요` : ""}
        </p>
      </div>
    </BoardLayout>
  );
}
