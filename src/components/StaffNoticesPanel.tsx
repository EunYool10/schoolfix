import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Loader2, Megaphone, Trash2 } from "lucide-react";
import { NOTICE_LIMITS, type SchoolNotice } from "../utils/notices";
import { formatPlannedDate, kstToday } from "../utils/plannedDate";

interface StaffNotice extends SchoolNotice {
  active: boolean;
}

interface Props {
  schoolId: string;
  /** 안내를 올리거나 내린 뒤 — 학생 화면 안내도 새로 받게 한다. */
  onChanged?: () => void;
}

/** 오늘부터 n일 뒤 "YYYY-MM-DD" (한국 날짜) */
function daysFromToday(days: number) {
  const today = kstToday();
  return new Date(Date.parse(`${today}T00:00:00Z`) + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/**
 * 알려진 문제 안내 — 운영진·교사가 이미 알고 있는 문제(공사·수리 대기 등)를 걸어 둔다.
 * 학생이 그 장소를 고르면 신고 화면에 먼저 보여서, 같은 신고가 처음부터 덜 들어오게 한다.
 */
export function StaffNoticesPanel({ schoolId, onChanged }: Props) {
  const [notices, setNotices] = useState<StaffNotice[]>([]);
  const [locationTypes, setLocationTypes] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    try {
      const [noticesRes, locationsRes] = await Promise.all([
        fetch(`/api/staff/notices?schoolId=${encodeURIComponent(schoolId)}`),
        fetch(`/api/schools/${encodeURIComponent(schoolId)}/locations`),
      ]);
      const [noticesJson, locationsJson] = await Promise.all([noticesRes.json(), locationsRes.json()]);
      if (!noticesRes.ok || !noticesJson.ok) throw new Error(noticesJson.error || "안내를 불러오지 못했습니다.");
      setNotices(Array.isArray(noticesJson.data) ? noticesJson.data : []);
      if (locationsJson.ok && Array.isArray(locationsJson.locationTypes)) setLocationTypes(locationsJson.locationTypes.map((entry: { type: string }) => entry.type));
    } catch (err) {
      setError(err instanceof Error ? err.message : "안내를 불러오지 못했습니다.");
    } finally {
      setLoading(false);
    }
  }, [schoolId]);

  useEffect(() => { void load(); }, [load]);

  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    setBusy(true); setError(""); setNotice("");
    try {
      const res = await fetch(`/api/staff/notices?schoolId=${encodeURIComponent(schoolId)}`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ locationType: form.get("locationType") || null, place: form.get("place"), text: form.get("text"), until: form.get("until") || null }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "안내를 올리지 못했습니다.");
      formElement.reset();
      setNotice("안내를 올렸습니다. 학생이 그 장소를 고르면 신고 화면에 보입니다.");
      await load();
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "안내를 올리지 못했습니다.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (item: StaffNotice) => {
    if (!window.confirm("이 안내를 내릴까요? 학생 화면에서 바로 사라집니다.")) return;
    setBusy(true); setError(""); setNotice("");
    try {
      const res = await fetch(`/api/staff/notices/${encodeURIComponent(item.id)}?schoolId=${encodeURIComponent(schoolId)}`, { method: "DELETE" });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "안내를 내리지 못했습니다.");
      setNotices((current) => current.filter((entry) => entry.id !== item.id));
      setNotice("안내를 내렸습니다.");
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "안내를 내리지 못했습니다.");
    } finally {
      setBusy(false);
    }
  };

  const active = notices.filter((item) => item.active);
  const ended = notices.filter((item) => !item.active);
  const today = kstToday();

  return (
    <div className="space-y-5">
      <p className="max-w-2xl text-sm leading-relaxed text-slate-600">
        공사 중이거나 수리를 기다리는 곳처럼 <strong>학교가 이미 알고 있는 문제</strong>를 걸어 두세요. 학생이 신고하면서 그 장소를 고르면 신고 화면에 먼저 보여서, 같은 신고가 덜 들어옵니다. 학생은 그래도 신고할 수 있습니다.
      </p>

      {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>}
      {notice && <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</p>}

      <form onSubmit={create} className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-5 sm:grid-cols-2">
        <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-900 sm:col-span-2"><Megaphone className="h-4 w-4 text-blue-600" />새 안내</h2>
        <label className="text-xs font-semibold text-slate-600">장소
          <select name="locationType" defaultValue="" className="mt-1.5 block h-10 w-full px-3 text-sm">
            <option value="">학교 전체 (모든 장소에 보여요)</option>
            {locationTypes.map((type) => <option key={type} value={type}>{type}</option>)}
          </select>
        </label>
        <label className="text-xs font-semibold text-slate-600">자세한 위치 <span className="font-normal text-slate-400">(선택)</span>
          <input name="place" maxLength={NOTICE_LIMITS.place} placeholder="예: 본관 3층 남자 화장실" className="mt-1.5 block h-10 w-full px-3 text-sm" />
        </label>
        <label className="text-xs font-semibold text-slate-600 sm:col-span-2">안내 내용
          <textarea name="text" required minLength={2} maxLength={NOTICE_LIMITS.text} rows={2} placeholder="예: 배관 공사 중이에요. 12월 10일까지 2층 화장실을 이용해 주세요." className="mt-1.5 block w-full px-3 py-2 text-sm" />
        </label>
        <label className="text-xs font-semibold text-slate-600">언제까지 보여 줄까요 <span className="font-normal text-slate-400">(비우면 내릴 때까지)</span>
          <input name="until" type="date" min={today} max={daysFromToday(NOTICE_LIMITS.maxDays)} className="mt-1.5 block h-10 w-full px-3 text-sm" />
        </label>
        <div className="flex items-end">
          <button disabled={busy} className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-blue-600 px-4 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-60">{busy && <Loader2 className="h-4 w-4 animate-spin" />}안내 올리기</button>
        </div>
      </form>

      <section>
        <h2 className="text-sm font-bold text-slate-900">지금 보이는 안내 <span className="font-normal text-slate-500">{active.length}개</span></h2>
        {loading ? <p className="mt-2 text-sm text-slate-500"><Loader2 className="inline h-4 w-4 animate-spin" /> 불러오는 중</p> : active.length === 0 ? (
          <p className="mt-2 rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">걸어 둔 안내가 없습니다.</p>
        ) : (
          <ul className="mt-2 divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-white">
            {active.map((item) => <NoticeRow key={item.id} item={item} busy={busy} onRemove={() => void remove(item)} />)}
          </ul>
        )}
      </section>

      {ended.length > 0 && (
        <section>
          <h2 className="text-sm font-bold text-slate-500">끝난 안내 <span className="font-normal">{ended.length}개 · 끝나고 {NOTICE_LIMITS.keepEndedDays}일 뒤 자동으로 지워져요</span></h2>
          <ul className="mt-2 divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-white opacity-70">
            {ended.map((item) => <NoticeRow key={item.id} item={item} busy={busy} onRemove={() => void remove(item)} />)}
          </ul>
        </section>
      )}
    </div>
  );
}

function NoticeRow({ item, busy, onRemove }: { item: StaffNotice; busy: boolean; onRemove: () => void }) {
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold text-slate-500">{[item.locationType ?? "학교 전체", item.place].filter(Boolean).join(" · ")}</p>
        <p className="mt-0.5 whitespace-pre-wrap text-sm leading-relaxed text-slate-900">{item.text}</p>
        <p className="mt-1 text-xs text-slate-500">
          {item.until ? `${formatPlannedDate(item.until)}까지` : "내릴 때까지"} · {new Date(item.createdAt).toLocaleDateString("ko-KR")}{item.createdBy ? ` · ${item.createdBy}` : ""}
        </p>
      </div>
      <button type="button" disabled={busy} onClick={onRemove} className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-bold text-slate-600 hover:border-rose-200 hover:text-rose-700 disabled:opacity-50"><Trash2 className="h-3.5 w-3.5" />내리기</button>
    </li>
  );
}
