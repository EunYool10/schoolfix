import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Check, ClipboardCheck, Loader2, Plus, TriangleAlert } from "lucide-react";
import { ISSUE_CATEGORIES } from "../types";
import { COMMON_INSPECTIONS, INSPECTION_CYCLES, INSPECTION_LIMITS, cycleLabel, type InspectionItem, type InspectionState } from "../utils/inspections";
import { shortPlannedDate } from "../utils/plannedDate";

type Item = InspectionItem & InspectionState;

interface Props {
  schoolId: string;
  /** 오늘 점검할 곳 수 — 메뉴 숫자 */
  onDueCount?: (count: number) => void;
  /** 받은 점검 목록 — 시설 분석·관리 지표가 같이 쓴다 */
  onItems?: (items: InspectionItem[]) => void;
  /** 점검에서 신고를 등록했을 때 — 신고 관리에서 그 신고를 연다 */
  onReportCreated?: (reportId: string) => void;
}

function dueText(item: Item) {
  if (!item.last) return { text: "아직 점검 기록 없음", tone: "font-semibold text-rose-600" };
  if (item.daysLeft < 0) return { text: `${-item.daysLeft}일 지남`, tone: "font-semibold text-rose-600" };
  if (item.daysLeft === 0) return { text: "오늘 점검", tone: "font-semibold text-rose-600" };
  if (item.state === "soon") return { text: `${item.daysLeft}일 남음`, tone: "font-semibold text-amber-700" };
  return { text: `${shortPlannedDate(item.dueDate)}까지`, tone: "text-slate-500" };
}

/**
 * 정기 점검 목록 — 소화기·비상구 표시등처럼 주기적으로 볼 곳을 만들고, 점검할 때마다 결과를 남긴다.
 * 문제가 있으면 그 자리에서 신고로 등록한다(신고 관리 목록에 "점검" 표시로 들어간다).
 */
export function StaffInspectionsPanel({ schoolId, onDueCount, onItems, onReportCreated }: Props) {
  const [items, setItems] = useState<Item[]>([]);
  const [locationTypes, setLocationTypes] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  /** 항목 추가·고치기 폼 — null 이면 닫힘, "new" 면 새 항목 */
  const [editing, setEditing] = useState<string | null>(null);
  /** "문제 있음" 기록 폼이 열린 항목 */
  const [issueFor, setIssueFor] = useState<string | null>(null);

  const apply = useCallback((list: Item[]) => {
    const sorted = [...list].sort((a, b) => a.daysLeft - b.daysLeft || a.name.localeCompare(b.name, "ko"));
    setItems(sorted);
    onDueCount?.(sorted.filter((item) => item.state === "due").length);
    onItems?.(sorted);
  }, [onDueCount, onItems]);

  const load = useCallback(async () => {
    try {
      const [listRes, locationsRes] = await Promise.all([
        fetch(`/api/staff/inspections?schoolId=${encodeURIComponent(schoolId)}`),
        fetch(`/api/schools/${encodeURIComponent(schoolId)}/locations`),
      ]);
      const [listJson, locationsJson] = await Promise.all([listRes.json(), locationsRes.json()]);
      if (!listRes.ok || !listJson.ok) throw new Error(listJson.error || "점검 목록을 불러오지 못했습니다.");
      apply(Array.isArray(listJson.data) ? listJson.data : []);
      if (locationsJson.ok && Array.isArray(locationsJson.locationTypes)) setLocationTypes(locationsJson.locationTypes.map((entry: { type: string }) => entry.type));
    } catch (err) {
      setError(err instanceof Error ? err.message : "점검 목록을 불러오지 못했습니다.");
    } finally {
      setLoading(false);
    }
  }, [schoolId, apply]);

  useEffect(() => { void load(); }, [load]);

  const request = async (id: string, url: string, init: RequestInit, done: string) => {
    setBusyId(id); setError(""); setNotice("");
    try {
      const res = await fetch(url, { headers: { "Content-Type": "application/json" }, ...init });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "저장하지 못했습니다.");
      setNotice(done);
      return json;
    } catch (err) {
      setError(err instanceof Error ? err.message : "저장하지 못했습니다.");
      return null;
    } finally {
      setBusyId(null);
    }
  };

  const saveItem = async (event: FormEvent<HTMLFormElement>, item: Item | null) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const body = JSON.stringify({ name: form.get("name"), locationType: form.get("locationType") || null, place: form.get("place"), cycleDays: Number(form.get("cycleDays")) });
    const json = item
      ? await request(item.id, `/api/staff/inspections/${encodeURIComponent(item.id)}?schoolId=${encodeURIComponent(schoolId)}`, { method: "PATCH", body }, "점검 항목을 고쳤습니다.")
      : await request("new", `/api/staff/inspections?schoolId=${encodeURIComponent(schoolId)}`, { method: "POST", body }, "점검 항목을 만들었습니다. 바로 점검할 곳으로 보입니다.");
    if (!json) return;
    setEditing(null);
    apply(item ? items.map((entry) => (entry.id === item.id ? json.data : entry)) : [...items, json.data]);
  };

  const removeItem = async (item: Item) => {
    if (!window.confirm(`'${item.name}' 점검 항목을 지울까요? 점검 기록도 함께 지워집니다. (등록한 신고는 남아요)`)) return;
    const json = await request(item.id, `/api/staff/inspections/${encodeURIComponent(item.id)}?schoolId=${encodeURIComponent(schoolId)}`, { method: "DELETE" }, "점검 항목을 지웠습니다.");
    if (json) apply(items.filter((entry) => entry.id !== item.id));
  };

  const check = async (item: Item, body: Record<string, unknown>) => {
    const json = await request(item.id, `/api/staff/inspections/${encodeURIComponent(item.id)}/check?schoolId=${encodeURIComponent(schoolId)}`, { method: "POST", body: JSON.stringify(body) },
      body.result === "ok" ? `'${item.name}' 이상 없음으로 기록했습니다.` : `'${item.name}' 문제를 기록했습니다.`);
    if (!json) return;
    setIssueFor(null);
    apply(items.map((entry) => (entry.id === item.id ? json.data : entry)));
    if (body.result === "ok") setNotice(`'${item.name}' 이상 없음으로 기록했습니다. 다음 점검은 ${shortPlannedDate(json.data.dueDate)} (${cycleLabel(item.cycleDays)})`);
    if (json.reportId) {
      setNotice(`'${item.name}' 문제를 ${json.reportId} 신고로 등록했습니다.`);
      onReportCreated?.(json.reportId);
    }
  };

  const submitIssue = (event: FormEvent<HTMLFormElement>, item: Item) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const asReport = form.get("asReport") === "on";
    void check(item, {
      result: "issue",
      note: form.get("note"),
      ...(asReport ? { report: { category: form.get("category"), title: form.get("title"), private: form.get("private") === "on" } } : {}),
    });
  };

  const dueCount = items.filter((item) => item.state === "due").length;

  const itemForm = (item: Item | null) => (
    <form onSubmit={(event) => void saveItem(event, item)} className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-5 sm:grid-cols-2">
      <h2 className="flex items-center gap-2 text-[15px] font-bold text-slate-900 sm:col-span-2"><ClipboardCheck className="h-4 w-4 text-blue-600" />{item ? "점검 항목 고치기" : "새 점검 항목"}</h2>
      <label className="text-xs font-semibold text-slate-600">점검할 것
        <input name="name" required minLength={2} maxLength={INSPECTION_LIMITS.name} list="inspection-name-options" defaultValue={item?.name ?? ""} placeholder="예: 본관 1층 소화기" className="mt-1.5 block h-10 w-full px-3 text-sm" />
      </label>
      <label className="text-xs font-semibold text-slate-600">점검 주기
        <select name="cycleDays" defaultValue={String(item?.cycleDays ?? 30)} className="mt-1.5 block h-10 w-full px-3 text-sm">
          {INSPECTION_CYCLES.map((cycle) => <option key={cycle.days} value={cycle.days}>{cycle.label}</option>)}
        </select>
      </label>
      <label className="text-xs font-semibold text-slate-600">장소 <span className="font-normal text-slate-400">(문제를 신고로 등록할 때 씀)</span>
        <select name="locationType" defaultValue={item?.locationType ?? ""} className="mt-1.5 block h-10 w-full px-3 text-sm">
          <option value="">정하지 않음 (기타)</option>
          {locationTypes.map((type) => <option key={type} value={type}>{type}</option>)}
        </select>
      </label>
      <label className="text-xs font-semibold text-slate-600">자세한 위치 <span className="font-normal text-slate-400">(선택)</span>
        <input name="place" maxLength={INSPECTION_LIMITS.place} defaultValue={item?.place ?? ""} placeholder="예: 본관 1층 중앙 계단 옆" className="mt-1.5 block h-10 w-full px-3 text-sm" />
      </label>
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <button disabled={busyId !== null} className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-blue-600 px-4 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-60">{busyId === (item?.id ?? "new") && <Loader2 className="h-4 w-4 animate-spin" />}{item ? "고친 내용 저장" : "항목 만들기"}</button>
        <button type="button" onClick={() => setEditing(null)} className="h-10 rounded-xl px-3 text-sm font-semibold text-slate-500 hover:text-slate-800">취소</button>
      </div>
    </form>
  );

  return (
    <div className="space-y-5">
      <p className="max-w-2xl text-sm leading-relaxed text-slate-600">
        소화기·비상구 유도등·정수기 필터처럼 <strong>주기적으로 볼 곳</strong>을 만들어 두고, 점검할 때마다 결과를 남기세요. 마지막 점검일에서 주기가 지나면 다시 <strong>점검할 곳</strong>으로 올라옵니다. 문제가 있으면 그 자리에서 신고로 등록할 수 있어요.
      </p>
      <datalist id="inspection-name-options">{COMMON_INSPECTIONS.map((name) => <option key={name} value={name} />)}</datalist>

      {error && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</p>}
      {notice && <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">{notice}</p>}

      {editing === "new" ? itemForm(null) : (
        <button type="button" onClick={() => { setEditing("new"); setIssueFor(null); }} className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-semibold text-slate-700 hover:border-slate-400"><Plus className="h-4 w-4" />점검 항목 추가</button>
      )}

      <section>
        <h2 className="text-sm font-bold text-slate-900">점검 목록 <span className="font-normal text-slate-500">{items.length}개{dueCount ? ` · 점검할 곳 ${dueCount}곳` : ""}</span></h2>
        {loading ? <p className="mt-2 text-sm text-slate-500"><Loader2 className="inline h-4 w-4 animate-spin" /> 불러오는 중</p> : items.length === 0 ? (
          <p className="mt-2 rounded-xl border border-slate-200 bg-white p-6 text-center text-sm text-slate-500">아직 점검 항목이 없습니다. ‘점검 항목 추가’로 만들어 주세요.</p>
        ) : (
          <ul className="mt-2 divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-white">
            {items.map((item) => {
              const due = dueText(item);
              const last = item.last;
              return (
                <li key={item.id} className="px-4 py-3.5">
                  {editing === item.id ? itemForm(item) : (
                    <>
                      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
                        <div className="min-w-0 flex-1">
                          <p className="flex flex-wrap items-baseline gap-x-2">
                            <span className="text-[15px] font-bold text-slate-900">{item.name}</span>
                            <span className={`text-sm ${due.tone}`}>{due.text}</span>
                          </p>
                          <p className="mt-0.5 text-[13px] text-slate-500">{[item.locationType, item.place].filter(Boolean).join(" · ") || "장소 정하지 않음"} · {cycleLabel(item.cycleDays)}</p>
                          {last && (
                            <p className="mt-0.5 text-[13px] text-slate-600">
                              마지막 {new Date(last.at).toLocaleDateString("ko-KR", { month: "numeric", day: "numeric" })} · <span className={last.result === "ok" ? "text-emerald-700" : "font-semibold text-rose-700"}>{last.result === "ok" ? "이상 없음" : "문제 있음"}</span>{last.reportId ? ` → ${last.reportId}` : ""} · {last.by}{last.note ? ` · “${last.note}”` : ""}
                            </p>
                          )}
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-2">
                          <button type="button" disabled={busyId !== null} onClick={() => void check(item, { result: "ok" })} className="inline-flex h-9 items-center gap-1 rounded-lg border border-emerald-200 bg-white px-3 text-sm font-bold text-emerald-700 hover:bg-emerald-50 disabled:opacity-50">{busyId === item.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}이상 없음</button>
                          <button type="button" disabled={busyId !== null} onClick={() => setIssueFor(issueFor === item.id ? null : item.id)} aria-expanded={issueFor === item.id} className="inline-flex h-9 items-center gap-1 rounded-lg border border-rose-200 bg-white px-3 text-sm font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-50"><TriangleAlert className="h-3.5 w-3.5" />문제 있음</button>
                          <button type="button" onClick={() => { setEditing(item.id); setIssueFor(null); }} className="text-xs font-semibold text-slate-500 hover:text-slate-800">고치기</button>
                          <button type="button" disabled={busyId !== null} onClick={() => void removeItem(item)} className="text-xs font-semibold text-slate-500 hover:text-rose-700 disabled:opacity-50">지우기</button>
                        </div>
                      </div>
                      {issueFor === item.id && (
                        <form onSubmit={(event) => submitIssue(event, item)} className="mt-3 grid gap-3 rounded-xl border border-rose-200 bg-rose-50/50 p-4 sm:grid-cols-2">
                          <label className="text-xs font-semibold text-slate-700 sm:col-span-2">무엇이 문제인가요
                            <textarea name="note" required minLength={2} maxLength={INSPECTION_LIMITS.note} rows={2} placeholder="예: 압력 게이지가 빨간 칸(충전 필요)에 있어요." className="mt-1.5 block w-full px-3 py-2 text-sm" />
                          </label>
                          <label className="flex items-center gap-2 text-sm font-semibold text-slate-800 sm:col-span-2">
                            <input type="checkbox" name="asReport" defaultChecked className="h-4 w-4 accent-blue-600" />신고로도 등록하기 <span className="text-xs font-normal text-slate-500">(신고 관리에 ‘확인 중’으로 들어가요)</span>
                          </label>
                          <label className="text-xs font-semibold text-slate-700">신고 제목
                            <input name="title" maxLength={100} defaultValue={`${item.name} 점검에서 발견`} className="mt-1.5 block h-10 w-full px-3 text-sm" />
                          </label>
                          <label className="text-xs font-semibold text-slate-700">문제 종류
                            <select name="category" defaultValue="안전 위험" className="mt-1.5 block h-10 w-full px-3 text-sm">
                              {ISSUE_CATEGORIES.map((category) => <option key={category} value={category}>{category}</option>)}
                            </select>
                          </label>
                          <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 sm:col-span-2">
                            <input type="checkbox" name="private" className="h-4 w-4 accent-slate-700" />학교만 보기 (학생 공개 목록에 올리지 않음)
                          </label>
                          <div className="flex flex-wrap gap-2 sm:col-span-2">
                            <button disabled={busyId !== null} className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-rose-600 px-4 text-sm font-bold text-white hover:bg-rose-700 disabled:opacity-60">{busyId === item.id && <Loader2 className="h-4 w-4 animate-spin" />}문제 기록하기</button>
                            <button type="button" onClick={() => setIssueFor(null)} className="h-10 rounded-xl px-3 text-sm font-semibold text-slate-500 hover:text-slate-800">취소</button>
                          </div>
                        </form>
                      )}
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
