import { useMemo } from "react";
import { Megaphone } from "lucide-react";
import { noticeActive, noticesFor, type PublicNotice } from "../utils/notices";
import { formatPlannedDate } from "../utils/plannedDate";

interface Props {
  notices: PublicNotice[];
  /**
   * 신고 화면 — 학생이 고른 장소 유형. 그 장소 안내와 학교 전체 안내만 보여 준다.
   * undefined 면 (신고 목록 화면) 지금 걸린 안내를 모두 보여 준다.
   */
  locationType?: string | null;
}

/**
 * 알려진 문제 안내 — 학교가 이미 알고 있는 문제. 같은 문제라면 신고하지 않아도 된다고 알려 준다.
 * 신고를 막지는 않는다.
 */
export function KnownIssuesPanel({ notices, locationType }: Props) {
  const forForm = locationType !== undefined;
  const list = useMemo(() => {
    if (forForm) return locationType ? noticesFor(notices, locationType) : [];
    // 목록 화면 — 학교 전체 안내를 먼저, 그다음 장소별 안내를 최신순으로
    return notices
      .filter((item) => noticeActive(item))
      .sort((a, b) => Number(a.locationType !== null) - Number(b.locationType !== null) || b.createdAt.localeCompare(a.createdAt));
  }, [notices, locationType, forForm]);
  if (list.length === 0) return null;

  return (
    <section aria-label="학교가 알고 있는 문제" className={`rounded-2xl border border-blue-200 bg-blue-50/70 p-4 ${forForm ? "mt-4" : ""}`}>
      <p className="flex items-center gap-1.5 text-sm font-extrabold text-blue-950">
        <Megaphone className="h-4 w-4" /> 학교에서 이미 알고 있어요
      </p>
      {forForm && (
        <p className="mt-1 text-xs leading-relaxed text-blue-900/80">
          아래와 같은 문제라면 신고하지 않아도 돼요. 다른 문제이거나 더 위험해졌다면 그대로 신고해 주세요.
        </p>
      )}
      <ul className="mt-2.5 space-y-2">
        {list.map((item) => (
          <li key={item.id} className="rounded-xl border border-blue-100 bg-white px-3.5 py-2.5">
            <p className="text-[11px] font-bold text-blue-800">{[item.locationType ?? "학교 전체", item.place].filter(Boolean).join(" · ")}</p>
            <p className="mt-0.5 whitespace-pre-wrap text-sm leading-relaxed text-slate-900">{item.text}</p>
            {item.until && <p className="mt-0.5 text-[11px] text-slate-500">{formatPlannedDate(item.until)}까지</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}
