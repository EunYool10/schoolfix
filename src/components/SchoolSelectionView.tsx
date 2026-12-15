import { Suspense, useEffect, useMemo, useState } from "react";
import { ArrowRight, Building2, Check, CheckCircle2, Mail, Search, Star, X } from "lucide-react";
import type { FormEvent } from "react";
import type { School } from "../types";
import type { PolicySection } from "./ServicePolicyDialog";
import { lazyScreen } from "../utils/lazyScreen";
// 약관·안내 문서는 열 때만 불러온다. 첫 화면에서 받을 코드 크기를 줄인다.
const ServicePolicyDialog = lazyScreen(() => import("./ServicePolicyDialog").then((m) => m.ServicePolicyDialog));

const FAVORITES_KEY = "schoolfix_favorite_schools_v1";

function loadFavoriteIds(): string[] {
  try {
    const stored = JSON.parse(localStorage.getItem(FAVORITES_KEY) || "[]");
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
  } catch { return []; }
}

function schoolLevel(school: School): number {
  if (school.schoolName.includes("초등학교")) return 0;
  if (school.schoolName.includes("중학교")) return 1;
  return 2;
}

interface Props {
  schools: School[];
  loading: boolean;
  error: string;
  initialSchoolId?: string;
  onRetry: () => void;
  onSelect: (school: School) => void;
}

function SchoolLogo({ school, selected }: { school: School; selected: boolean }) {
  const [failed, setFailed] = useState(false);
  // Google favicon 서비스는 sz를 크게 요청해도 원본(대부분 16×16, 29×30)을 그대로 준다.
  // 작은 아이콘을 칸 전체로 늘리면 깨져 보이므로, 원본이 작으면 작게 그린다.
  const [small, setSmall] = useState(false);
  // 학교마다 favicon.ico를 제공하지 않거나 실제 로고가 다른 경로에 있어,
  // 공식 홈페이지의 favicon을 조회하는 서비스로 로고를 가져온다.
  const officialLogo = school.id === "gahs-h"
    ? "https://gahs-h.goegm.kr/images/web/gahs-h/sub/img0107.png"
    : `https://www.google.com/s2/favicons?domain_url=${encodeURIComponent(school.officialWebsite)}&sz=256`;

  return (
    <span className={`flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl border bg-white ${selected ? "border-blue-200" : "border-slate-200"}`}>
      {!failed ? (
        <img
          src={officialLogo}
          alt={`${school.schoolName} 학교 로고`}
          className={small ? "h-6 w-6 object-contain" : "h-full w-full object-contain p-1.5"}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={(event) => {
            const { naturalWidth, naturalHeight } = event.currentTarget;
            if (!naturalWidth || !naturalHeight) setFailed(true);
            else setSmall(Math.max(naturalWidth, naturalHeight) < 48);
          }}
          onError={() => setFailed(true)}
        />
      ) : <Building2 className={`h-6 w-6 ${selected ? "text-blue-700" : "text-blue-600"}`} />}
    </span>
  );
}

export function SchoolSelectionView({ schools, loading, error, initialSchoolId = "", onRetry, onSelect }: Props) {
  const [selectedId, setSelectedId] = useState(initialSchoolId);
  const [searchQuery, setSearchQuery] = useState("");
  const [schoolFilter, setSchoolFilter] = useState<"all" | "elementary" | "middle" | "high" | "specialized" | "specialPurpose" | "general" | "favorites">("all");
  const [sortMode, setSortMode] = useState<"level" | "name">("level");
  const [favoriteIds, setFavoriteIds] = useState<string[]>(loadFavoriteIds);
  const [showApplication, setShowApplication] = useState(false);
  const [schoolName, setSchoolName] = useState("");
  const [website, setWebsite] = useState("");
  const [address, setAddress] = useState("");
  const [reason, setReason] = useState("");
  const [requests, setRequests] = useState("");
  const [replyEmail, setReplyEmail] = useState("");
  const [mailNotice, setMailNotice] = useState(false);
  const [applicationMethod, setApplicationMethod] = useState<"internal" | "email">("internal");
  const [sendingApplication, setSendingApplication] = useState(false);
  const [applicationError, setApplicationError] = useState("");
  const [applicationSent, setApplicationSent] = useState(false);
  const [termsAgreed, setTermsAgreed] = useState(false);
  const [privacyAgreed, setPrivacyAgreed] = useState(false);
  const [policySection, setPolicySection] = useState<PolicySection | null>(null);

  useEffect(() => {
    if (initialSchoolId && schools.some((school) => school.id === initialSchoolId)) {
      setSelectedId((current) => current || initialSchoolId);
    }
  }, [initialSchoolId, schools]);

  const selectedSchool = schools.find((school) => school.id === selectedId) || null;
  const displayedSchools = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase();
    const filtered = schools.filter((school) => {
      const level = schoolLevel(school);
      const matchesLevel = schoolFilter === "all"
        || (schoolFilter === "elementary" && level === 0)
        || (schoolFilter === "middle" && level === 1)
        || (schoolFilter === "high" && level === 2)
        || (schoolFilter === "specialized" && school.highSchoolType === "특성화고")
        || (schoolFilter === "specialPurpose" && school.highSchoolType === "특목고")
        || (schoolFilter === "general" && school.highSchoolType === "일반고")
        || (schoolFilter === "favorites" && favoriteIds.includes(school.id));
      const matchesSearch = !query || `${school.schoolName} ${school.address}`.toLocaleLowerCase().includes(query);
      return matchesLevel && matchesSearch;
    });
    const collator = new Intl.Collator("ko");
    return filtered.sort((a, b) => {
      if (a.id === "cem-h") return -1;
      if (b.id === "cem-h") return 1;
      if (sortMode === "name") return collator.compare(a.schoolName, b.schoolName);
      return schoolLevel(a) - schoolLevel(b) || collator.compare(a.schoolName, b.schoolName);
    });
  }, [schools, searchQuery, schoolFilter, sortMode, favoriteIds]);

  useEffect(() => {
    try { localStorage.setItem(FAVORITES_KEY, JSON.stringify(favoriteIds)); } catch { /* favorites remain available in memory */ }
  }, [favoriteIds]);

  const toggleFavorite = (schoolId: string) => {
    setFavoriteIds((current) => current.includes(schoolId) ? current.filter((id) => id !== schoolId) : [...current, schoolId]);
  };

  const submitApplication = async (event: FormEvent) => {
    event.preventDefault();
    setApplicationError("");
    if (applicationMethod === "internal") {
      setSendingApplication(true);
      try {
        const response = await fetch("/api/school-applications", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ schoolName, website, address, reason, requests, replyEmail }),
        });
        const json = await response.json();
        if (!response.ok || !json.ok) throw new Error(json.error || "신청을 접수하지 못했습니다.");
        setApplicationSent(true);
      } catch (error) {
        setApplicationError(error instanceof Error ? error.message : "신청을 접수하지 못했습니다.");
      } finally {
        setSendingApplication(false);
      }
      return;
    }
    const subject = `[SchoolFix 학교 지원 신청] ${schoolName.trim()}`;
    const body = [
      `학교 공식 명칭: ${schoolName.trim()}`,
      `공식 홈페이지: ${website.trim()}`,
      `주소 또는 지역: ${address.trim()}`,
      `신청 사유: ${reason.trim()}`,
      `추가 요청 사항: ${requests.trim() || "없음"}`,
      `회신 이메일: ${replyEmail.trim() || "미기재"}`,
      "",
      "※ 이 메일은 신청 초안입니다. 메일 앱에서 직접 전송을 완료해 주세요.",
    ].join("\n");
    window.location.href = `mailto:eunyool100208@gmail.com?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    setMailNotice(true);
  };

  return (
    <main className="min-h-screen px-4 pb-16 pt-8 sm:px-6 sm:pt-14">
      <div className="mx-auto max-w-3xl">
        <div className="mb-8">
          <span className="flex items-center gap-2.5"><img src="/icon-192.png" alt="" className="h-9 w-9 rounded-[10px]" /><span className="font-display text-xl text-slate-900">SchoolFix</span></span>
          <p className="mt-8 font-hand text-[22px] leading-none text-blue-600">반가워요!</p>
          <h1 className="mt-3 break-keep text-[30px] leading-snug text-slate-900 sm:text-[38px]">어느 학교에 다니고 있나요?</h1>
          <p className="mt-2 max-w-xl break-keep text-[15px] leading-relaxed text-slate-600">학교를 고르면 그 학교의 장소 목록과 신고만 보여요. 나중에 머리글에서 언제든 바꿀 수 있어요.</p>
        </div>

        {loading ? <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">지원 학교 정보를 불러오는 중…</div> : error ? <div className="rounded-2xl border border-rose-200 bg-white p-6 text-center"><p role="alert" className="text-sm text-rose-700">{error}</p><button onClick={onRetry} className="mt-3 rounded-xl bg-blue-600 px-4 py-2 text-sm font-bold text-white">다시 시도</button></div> : (
          <>
            <div className="mb-3 flex flex-col gap-2 sm:flex-row">
              <label className="relative block flex-1"><span className="sr-only">학교 검색</span><Search className="pointer-events-none absolute left-4 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-slate-400" /><input value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder="학교 이름이나 주소로 찾기" className="h-12 w-full pl-11 pr-3 text-[15px]" /></label>
              <div className="flex gap-2">
                <label className="flex-1 sm:flex-none"><span className="sr-only">보기</span>
                  <select value={schoolFilter} onChange={(event) => setSchoolFilter(event.target.value as typeof schoolFilter)} className="h-12 w-full px-3 text-sm sm:w-36">
                    <option value="all">전체 학교</option><option value="elementary">초등학교만</option><option value="middle">중학교만</option><option value="high">고등학교만</option><option value="specialized">특성화고만</option><option value="specialPurpose">특목고만</option><option value="general">일반고만</option><option value="favorites">즐겨찾기만</option>
                  </select>
                </label>
                <label className="flex-1 sm:flex-none"><span className="sr-only">정렬</span>
                  <select value={sortMode} onChange={(event) => setSortMode(event.target.value as typeof sortMode)} className="h-12 w-full px-3 text-sm sm:w-40">
                    <option value="level">초·중·고 순</option><option value="name">가나다순</option>
                  </select>
                </label>
              </div>
            </div>
            <p className="mb-3 text-xs text-slate-500">{displayedSchools.length}개 학교 · 별을 누르면 즐겨찾기에 남아요.</p>
            {displayedSchools.length === 0 ? <p className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-600">{schoolFilter === "favorites" && favoriteIds.length === 0 ? "즐겨찾기한 학교가 없어요. 학교 옆의 별을 눌러 추가해 주세요." : "찾는 학교가 없어요."}</p> : (
            <ul className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white">
              {displayedSchools.map((school) => {
                const selected = selectedId === school.id;
                const isFavorite = favoriteIds.includes(school.id);
                return <li key={school.id} className={`flex items-center ${selected ? "bg-blue-50" : ""}`}>
                  <button type="button" aria-pressed={selected} onClick={() => setSelectedId(school.id)} onDoubleClick={() => onSelect(school)} className="flex min-w-0 flex-1 items-center gap-3.5 px-4 py-3.5 text-left sm:px-5">
                    <SchoolLogo school={school} selected={selected} />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-baseline gap-x-2"><span className={`text-base font-bold ${selected ? "text-blue-800" : "text-slate-900"}`}>{school.schoolName}</span>{school.highSchoolType && <span className="text-xs font-semibold text-indigo-600">{school.highSchoolType}</span>}</span>
                      <span className="mt-0.5 block truncate text-xs text-slate-500">{school.address}</span>
                    </span>
                    <span aria-hidden="true" className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 ${selected ? "border-blue-600 bg-blue-600 text-white" : "border-slate-300"}`}>{selected && <Check className="h-3.5 w-3.5" strokeWidth={3} />}</span>
                  </button>
                  <button type="button" aria-label={isFavorite ? `${school.schoolName} 즐겨찾기 해제` : `${school.schoolName} 즐겨찾기 추가`} aria-pressed={isFavorite} onClick={() => toggleFavorite(school.id)} className={`mr-2 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition sm:mr-3 ${isFavorite ? "text-amber-500" : "text-slate-300 hover:text-amber-500"}`} title={isFavorite ? "즐겨찾기 해제" : "즐겨찾기 추가"}><Star className={`h-5 w-5 ${isFavorite ? "fill-current" : ""}`} /></button>
                </li>;
              })}
            </ul>)}
          </>
        )}

        {!loading && !error && schools.length > 0 && <div className="sticky bottom-3 z-10 mt-4 flex items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-3 shadow-[0_8px_28px_rgba(27,34,48,0.12)] sm:p-4"><p className="min-w-0 truncate text-sm text-slate-600">{selectedSchool ? <><span className="font-bold text-slate-900">{selectedSchool.schoolName}</span>를 골랐어요</> : "학교를 골라 주세요"}</p><button type="button" disabled={!selectedSchool} onClick={() => selectedSchool && onSelect(selectedSchool)} className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-bold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-300">들어가기 <ArrowRight className="h-4 w-4" /></button></div>}

        <div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-6">
          <div><p className="text-[15px] font-bold text-slate-900">우리 학교가 없나요?</p><p className="mt-0.5 text-sm text-slate-600">학교 정보와 실제 시설 구성을 확인한 뒤 추가할지 알려 드려요.</p></div>
          <button type="button" onClick={() => { setMailNotice(false); setApplicationError(""); setApplicationSent(false); setTermsAgreed(false); setPrivacyAgreed(false); setApplicationMethod("internal"); setShowApplication(true); }} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-800 hover:border-slate-400"><Mail className="h-4 w-4 text-slate-500" />학교 추가 신청</button>
        </div>
        <p className="mt-6 text-xs text-slate-400">지원 학교만 목록에 보여요. 학교별 위치 정보는 공식 공개 자료로 확인한 내용만 등록해요.</p>
      </div>

      {showApplication && <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/55 p-0 backdrop-blur-sm sm:items-center sm:p-4" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowApplication(false); }}>
        <section role="dialog" aria-modal="true" aria-labelledby="school-application-title" className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-t-3xl bg-white p-5 shadow-2xl sm:rounded-3xl sm:p-7">
          <div className="flex items-start justify-between gap-4"><div><h2 id="school-application-title" className="font-display text-xl text-slate-900">학교 추가 신청</h2><p className="mt-1 text-xs leading-relaxed text-slate-600">지원 여부를 검토할 수 있도록 학교 정보를 알려주세요.</p></div><button type="button" aria-label="닫기" onClick={() => setShowApplication(false)} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"><X className="h-5 w-5" /></button></div>
          {applicationSent ? <div className="mt-5 rounded-xl border border-emerald-200 bg-emerald-50 p-5 text-center"><CheckCircle2 className="mx-auto h-8 w-8 text-emerald-700" /><h3 className="mt-2 font-bold text-emerald-950">신청을 운영진에게 전달했습니다</h3><p className="mt-1 text-sm leading-relaxed text-emerald-800">운영진 로그인 후 학교 신청 메일함에서 확인할 수 있습니다.</p><button type="button" onClick={() => setShowApplication(false)} className="mt-4 min-h-10 rounded-lg bg-emerald-700 px-5 text-sm font-bold text-white">닫기</button></div> : <>
          <p className="mt-4 text-xs leading-relaxed text-slate-600">현재 지원하지 않는 학교는 추가 신청을 통해 검토받을 수 있습니다. 학교 정보와 실제 시설 구성을 확인한 후 지원 여부를 안내합니다.</p>
          <form className="mt-5 space-y-3" onSubmit={submitApplication}>
            <fieldset className="grid grid-cols-2 gap-2"><legend className="mb-1 text-xs font-bold text-slate-700">전달 방법 <span className="font-normal text-rose-600">(하나 선택)</span></legend><label className={`cursor-pointer rounded-xl border p-3 text-left text-sm font-bold ${applicationMethod === "internal" ? "border-blue-600 bg-blue-50 text-blue-800 ring-1 ring-blue-200" : "border-slate-200 text-slate-600"}`}><input className="sr-only" type="radio" name="application-method" value="internal" checked={applicationMethod === "internal"} onChange={() => setApplicationMethod("internal")} /><Mail className="mb-1 h-4 w-4" />웹 내부로 전달<p className="mt-1 text-[11px] font-normal leading-relaxed">운영진 로그인 후 메일함에서 확인</p></label><label className={`cursor-pointer rounded-xl border p-3 text-left text-sm font-bold ${applicationMethod === "email" ? "border-blue-600 bg-blue-50 text-blue-800 ring-1 ring-blue-200" : "border-slate-200 text-slate-600"}`}><input className="sr-only" type="radio" name="application-method" value="email" checked={applicationMethod === "email"} onChange={() => setApplicationMethod("email")} /><Mail className="mb-1 h-4 w-4" />메일로 전달<p className="mt-1 text-[11px] font-normal leading-relaxed">내 메일 앱에서 직접 전송</p></label></fieldset>
            <label className="block text-xs font-bold text-slate-700">학교 공식 명칭<input required value={schoolName} onChange={(e) => setSchoolName(e.target.value)} maxLength={100} className="mt-1.5 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm" /></label>
            <label className="block text-xs font-bold text-slate-700">학교 공식 홈페이지<input required type="url" value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://..." className="mt-1.5 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm" /></label>
            <label className="block text-xs font-bold text-slate-700">학교 주소 또는 지역<input required value={address} onChange={(e) => setAddress(e.target.value)} maxLength={200} className="mt-1.5 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm" /></label>
            <label className="block text-xs font-bold text-slate-700">신청 사유<textarea required value={reason} onChange={(e) => setReason(e.target.value)} maxLength={1000} rows={2} className="mt-1.5 w-full rounded-lg border border-slate-300 p-3 text-sm" /></label>
            <label className="block text-xs font-bold text-slate-700">추가 요청 사항<textarea value={requests} onChange={(e) => setRequests(e.target.value)} maxLength={1000} rows={2} className="mt-1.5 w-full rounded-lg border border-slate-300 p-3 text-sm" /></label>
            <label className="block text-xs font-bold text-slate-700">회신 이메일 <span className="font-normal text-slate-400">(선택)</span><input type="email" value={replyEmail} onChange={(e) => setReplyEmail(e.target.value)} className="mt-1.5 h-10 w-full rounded-lg border border-slate-300 px-3 text-sm" /></label>
            <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed text-slate-700"><label className="flex items-start gap-2"><input required type="checkbox" checked={termsAgreed} onChange={(event) => setTermsAgreed(event.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-blue-700" /><span><strong>서비스 이용약관</strong>에 동의합니다. <button type="button" onClick={() => setPolicySection("terms")} className="font-bold text-blue-700 underline">내용 보기</button></span></label><label className="flex items-start gap-2"><input required type="checkbox" checked={privacyAgreed} onChange={(event) => setPrivacyAgreed(event.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-blue-700" /><span><strong>개인정보 수집·이용 안내</strong>를 읽고 동의합니다. <button type="button" onClick={() => setPolicySection("privacy")} className="font-bold text-blue-700 underline">내용 보기</button><span className="mt-1 block text-slate-500">회신 이메일은 선택 항목입니다. 동의하지 않으면 학교 추가 신청을 보낼 수 없습니다.</span></span></label></div>
            {applicationError && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-xs leading-relaxed text-rose-800">{applicationError}</p>}
            {mailNotice && <p role="status" className="flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-xs leading-relaxed text-amber-900"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />메일 앱에 신청 내용을 작성했습니다. 실제 전달은 메일 앱에서 전송을 완료해야 합니다.</p>}
            <button disabled={sendingApplication} className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-blue-700 px-4 py-2.5 text-sm font-bold text-white hover:bg-blue-800 disabled:opacity-60"><Mail className="h-4 w-4" />{sendingApplication ? "접수 중…" : applicationMethod === "internal" ? "운영진에게 신청 보내기" : "메일 앱에서 신청서 작성"}</button>
          </form></>}
        </section>
      </div>}
      {policySection && <Suspense fallback={null}><ServicePolicyDialog section={policySection} onClose={() => setPolicySection(null)} /></Suspense>}
    </main>
  );
}
