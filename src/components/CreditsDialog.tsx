import { useEffect, useRef } from "react";
import { X } from "lucide-react";

interface Props {
  onClose: () => void;
}

// 하단 "제작한 사람들" 창에 나오는 역할과 이름.
const CREDITS: { role: string; names: string }[] = [
  { role: "제작", names: "은율" },
  { role: "아이디어", names: "진" },
  { role: "QA", names: "호승, 우찬" },
  { role: "기초틀", names: "제미나이, 클로드, 코덱스" },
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
      <section role="dialog" aria-modal="true" aria-labelledby="credits-title" className="w-full max-w-sm overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl">
        <header className="flex items-start justify-between gap-4 px-6 pb-2 pt-6">
          <h2 id="credits-title" className="font-display text-2xl text-slate-900">제작한 사람들</h2>
          <button ref={closeRef} type="button" aria-label="닫기" onClick={onClose} className="-mr-2 rounded-xl p-2 text-slate-500 hover:bg-slate-100"><X className="h-5 w-5" /></button>
        </header>
        <dl className="divide-y divide-slate-100 px-6 pb-6">
          {CREDITS.map((credit) => (
            <div key={credit.role} className="flex items-baseline gap-4 py-3">
              <dt className="w-20 shrink-0 text-sm font-semibold text-slate-500">{credit.role}</dt>
              <dd className="text-[15px] font-bold text-slate-900">{credit.names}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
