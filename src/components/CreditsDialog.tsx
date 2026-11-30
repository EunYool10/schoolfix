import { useEffect, useRef } from "react";
import { X } from "lucide-react";

interface Props {
  onClose: () => void;
}

interface Person {
  name: string;
  role: string;
  work: string; // 맡은 일 한 줄
  avatar: string; // 이니셜 동그라미 색
  label: string; // 역할 글자 색
}

// 하단 "제작한 사람들" 창. LEAD는 위쪽 강조 칸, PEOPLE은 그 아래 한 사람씩 한 줄.
const LEAD: Person = { name: "은율", role: "제작", work: "기획 · 디자인 · 개발", avatar: "bg-blue-600 text-white", label: "text-blue-700" };
const PEOPLE: Person[] = [
  { name: "진", role: "아이디어", work: "서비스 아이디어 제안", avatar: "bg-amber-100 text-amber-800", label: "text-amber-700" },
  { name: "호승", role: "QA", work: "직접 써 보며 오류 찾기", avatar: "bg-emerald-100 text-emerald-800", label: "text-emerald-700" },
  { name: "우찬", role: "QA", work: "직접 써 보며 오류 찾기", avatar: "bg-emerald-100 text-emerald-800", label: "text-emerald-700" },
  { name: "클로드", role: "기초틀", work: "처음 코드 뼈대", avatar: "bg-violet-100 text-violet-800", label: "text-violet-700" },
];

function Avatar({ person, size }: { person: Person; size: "lg" | "md" }) {
  const box = size === "lg" ? "h-14 w-14 text-2xl" : "h-11 w-11 text-lg";
  return <span aria-hidden="true" className={`grid shrink-0 place-items-center rounded-full font-display ${box} ${person.avatar}`}>{person.name.slice(0, 1)}</span>;
}

export function CreditsDialog({ onClose }: Props) {
  const closeRef = useRef<HTMLButtonElement | null>(null);

  // 열릴 때 한 번만 닫기 버튼에 포커스를 준다.
  useEffect(() => { closeRef.current?.focus(); }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-slate-900/50 p-0 sm:items-center sm:p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section role="dialog" aria-modal="true" aria-labelledby="credits-title" className="flex max-h-[90vh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl">
        <header className="flex items-center gap-3.5 px-6 pb-4 pt-6">
          <img src="/favicon.svg" alt="" width={44} height={44} className="h-11 w-11 shrink-0 rounded-xl border border-slate-200" />
          <div className="min-w-0 flex-1">
            <p className="font-hand text-lg leading-none text-blue-600">SchoolFix</p>
            <h2 id="credits-title" className="mt-1 font-display text-2xl text-slate-900">제작한 사람들</h2>
          </div>
          <button ref={closeRef} type="button" aria-label="닫기" onClick={onClose} className="-mr-2 self-start rounded-xl p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-600"><X className="h-5 w-5" /></button>
        </header>

        <div className="overflow-y-auto px-6 pb-6">
          <div className="flex items-center gap-4 rounded-2xl bg-blue-50 px-4 py-4">
            <Avatar person={LEAD} size="lg" />
            <div className="min-w-0">
              <p className={`text-[13px] font-semibold ${LEAD.label}`}>{LEAD.role}</p>
              <p className="font-display text-2xl leading-tight text-slate-900">{LEAD.name}</p>
              <p className="mt-0.5 text-sm text-slate-600">{LEAD.work}</p>
            </div>
          </div>

          <ul className="mt-2 divide-y divide-slate-100">
            {PEOPLE.map((person) => (
              <li key={person.name} className="flex items-center gap-4 px-1 py-3.5">
                <Avatar person={person} size="md" />
                <div className="min-w-0 flex-1 break-keep">
                  <p className="flex flex-wrap items-baseline gap-x-2">
                    <span className="text-[15px] font-bold text-slate-900">{person.name}</span>
                    <span className={`text-[13px] font-semibold ${person.label}`}>{person.role}</span>
                  </p>
                  <p className="mt-0.5 text-sm text-slate-500">{person.work}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </section>
    </div>
  );
}
