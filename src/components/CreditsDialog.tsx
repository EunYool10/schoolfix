import { useEffect, useRef } from "react";
import { X } from "lucide-react";

interface Props {
  onClose: () => void;
}

// 하단 "제작한 사람들" 창. LEAD는 크게, CREDITS는 그 아래 한 줄에 나란히 보여 준다.
const LEAD = { role: "제작", names: ["은율"] };
const CREDITS: { role: string; names: string[] }[] = [
  { role: "아이디어", names: ["진"] },
  { role: "QA", names: ["호승", "우찬"] },
  { role: "기초틀", names: ["클로드"] },
];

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
      <section role="dialog" aria-modal="true" aria-labelledby="credits-title" className="relative w-full max-w-md overflow-hidden rounded-t-3xl bg-white px-6 pb-9 pt-10 text-center shadow-2xl sm:rounded-3xl">
        <button ref={closeRef} type="button" aria-label="닫기" onClick={onClose} className="absolute right-4 top-4 rounded-xl p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-600"><X className="h-5 w-5" /></button>
        <p className="font-hand text-xl leading-none text-blue-600">SchoolFix</p>
        <h2 id="credits-title" className="mt-2 font-display text-2xl text-slate-900">제작한 사람들</h2>

        <dl className="mt-8">
          <dt className="text-[13px] font-semibold text-blue-600">{LEAD.role}</dt>
          <dd className="mt-1.5 font-display text-4xl text-slate-900">{LEAD.names.join(", ")}</dd>
        </dl>

        <dl className="mx-auto mt-8 grid max-w-sm grid-cols-3 border-t border-slate-100 pt-7">
          {CREDITS.map((credit) => (
            <div key={credit.role} className="px-1">
              <dt className="text-[13px] font-semibold text-blue-600">{credit.role}</dt>
              {credit.names.map((name) => (
                <dd key={name} className="mt-1.5 font-display text-xl leading-tight text-slate-900">{name}</dd>
              ))}
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
