import { useEffect, useMemo, useState } from "react";
import { Maximize, X } from "lucide-react";
import { STATUS_MAP, type SchoolReport } from "../types";
import { fixedInText, summarizeBoard } from "../utils/statusBoard";
import { noticeActive, type PublicNotice } from "../utils/notices";
import { formatPlannedDate } from "../utils/plannedDate";

interface Props {
  schoolName: string;
  /** 공개 목록 (학교만 보는 신고·보류 신고는 없다) */
  reports: SchoolReport[];
  notices: PublicNotice[];
  onRefresh: () => void;
  onExit: () => void;
}

/** 현황판이 목록을 다시 받아오는 간격 */
const REFRESH_MS = 60 * 1000;

const place = (r: SchoolReport) => [r.locationType || r.location, r.locationDetail].filter(Boolean).join(" · ");

/**
 * 공개 현황판 — 학교 현관 TV나 게시판 모니터에 띄워 두는 화면.
 * 이번 달 접수·고친 곳·평균 처리 기간과 최근 고친 곳, 지금 고치고 있는 곳, 학교가 알고 있는 문제를 크게 보여 준다.
 * 1분마다 새로 받아오고, 주소(/?view=board&school=…)를 그대로 열어 두면 된다.
 */
export function StatusBoardView({ schoolName, reports, notices, onRefresh, onExit }: Props) {
  const [now, setNow] = useState(() => Date.now());
  const [syncedAt, setSyncedAt] = useState(() => Date.now());

  useEffect(() => {
    const clock = window.setInterval(() => setNow(Date.now()), 30 * 1000);
    const refresh = window.setInterval(() => { onRefresh(); setSyncedAt(Date.now()); }, REFRESH_MS);
    return () => { window.clearInterval(clock); window.clearInterval(refresh); };
  }, [onRefresh]);

  const board = useMemo(() => summarizeBoard(reports, now), [reports, now]);
  const activeNotices = notices.filter((item) => noticeActive(item)).slice(0, 4);
  const host = typeof window !== "undefined" ? window.location.host : "";
  const month = Number(board.month.slice(5));
  const clock = new Date(now);

  const goFullscreen = () => {
    const el = document.documentElement;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void el.requestFullscreen?.().catch(() => undefined);
  };

  const numbers: Array<[string, string, string]> = [
    [`${month}월에 들어온 신고`, String(board.received), "건"],
    [`${month}월에 고친 곳`, String(board.fixed), "곳"],
    ["고치는 데 걸린 시간", board.avgDays === null ? "-" : board.avgDays < 1 ? "1일 안" : String(board.avgDays), board.avgDays === null ? "" : board.avgDays < 1 ? "(평균)" : "일 (평균)"],
    ["지금 처리 중", String(board.open), "건"],
  ];

  return (
    <div className="min-h-screen bg-white px-5 py-6 text-slate-900 sm:px-10 sm:py-9">
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <p className="font-hand text-2xl leading-none text-blue-600">SchoolFix</p>
          <h1 className="mt-2 break-keep font-display text-3xl leading-tight sm:text-5xl">{schoolName} 시설 신고 현황</h1>
        </div>
        <div className="flex items-start gap-3">
          <p className="text-right">
            <span className="block font-display text-3xl tabular-nums sm:text-5xl">{clock.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })}</span>
            <span className="text-sm text-slate-500 sm:text-lg">{clock.toLocaleDateString("ko-KR", { month: "long", day: "numeric", weekday: "long" })}</span>
          </p>
          <div className="flex flex-col gap-1 print:hidden">
            <button type="button" onClick={onExit} aria-label="현황판 닫기" className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X className="h-5 w-5" /></button>
            <button type="button" onClick={goFullscreen} aria-label="전체 화면" className="rounded-lg p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><Maximize className="h-5 w-5" /></button>
          </div>
        </div>
      </header>

      <dl className="grid grid-cols-2 gap-x-8 border-b border-slate-200 lg:grid-cols-4">
        {numbers.map(([label, value, unit]) => (
          <div key={label} className="py-6">
            <dt className="text-sm font-semibold text-slate-500 sm:text-lg">{label}</dt>
            <dd className="mt-1 flex items-baseline gap-1.5">
              <span className="font-display text-5xl tabular-nums sm:text-7xl">{value}</span>
              <span className="text-base text-slate-500 sm:text-xl">{unit}</span>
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
                    <p className="truncate text-sm text-slate-500 sm:text-base">{place(r)}</p>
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
              {board.working.map((r) => (
                <li key={r.id} className="flex items-center gap-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-base font-bold sm:text-xl">{r.title || `${r.location} ${r.category}`}</p>
                    <p className="truncate text-sm text-slate-500 sm:text-base">{place(r)}{(r.meTooCount ?? 0) > 0 ? ` · 같이 겪은 학생 ${r.meTooCount}명` : ""}</p>
                  </div>
                  <p className="shrink-0 text-right text-sm sm:text-base">
                    <span className={`block font-semibold ${STATUS_MAP[r.status]?.textColor ?? "text-slate-700"}`}>{STATUS_MAP[r.status]?.label ?? r.status}</span>
                    {r.plannedDate && <span className="text-slate-600">{formatPlannedDate(r.plannedDate)}쯤</span>}
                  </p>
                </li>
              ))}
            </ul>
          )}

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
        </section>
      </div>

      <footer className="mt-10 flex flex-wrap items-end justify-between gap-3 border-t border-slate-200 pt-5 text-sm text-slate-500 sm:text-lg">
        <p>고장 난 곳을 보면 휴대폰으로 <strong className="text-slate-900">{host}</strong> 에서 알려 주세요. 이름 없이 익명으로 신고할 수 있어요.</p>
        <p className="tabular-nums">1분마다 새로고침 · 마지막 {new Date(syncedAt).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })}</p>
      </footer>
    </div>
  );
}
