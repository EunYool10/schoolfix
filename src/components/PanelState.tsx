import type { ReactNode } from "react";
import { AlertCircle, Loader2, Lock } from "lucide-react";

/**
 * 운영진 화면의 공통 상태 표시 — 불러오는 중 · 오류 · 빈 목록 · 권한 없음.
 * 화면마다 같은 모양으로 보여 줘서, 지금 무슨 상태인지 바로 알 수 있게 한다.
 */
export function PanelState({ kind, title, children, onRetry, compact = false }: {
  kind: "loading" | "error" | "empty" | "denied";
  title?: string;
  children?: ReactNode;
  onRetry?: () => void;
  compact?: boolean;
}) {
  const pad = compact ? "px-4 py-5" : "px-5 py-10";
  if (kind === "loading") {
    return (
      <p role="status" aria-live="polite" className={`flex items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white text-sm text-slate-500 ${pad}`}>
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />{title ?? "불러오는 중입니다"}
      </p>
    );
  }
  if (kind === "error") {
    return (
      <div role="alert" className={`rounded-2xl border border-rose-200 bg-rose-50 text-sm text-rose-800 ${compact ? "px-4 py-3" : "px-5 py-5"}`}>
        <p className="flex items-start gap-2 font-semibold"><AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{title ?? "불러오지 못했습니다."}</p>
        {children && <div className="mt-1 pl-6 leading-relaxed text-rose-700">{children}</div>}
        {onRetry && <button type="button" onClick={onRetry} className="ml-6 mt-3 rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-bold text-rose-800 hover:border-rose-400">다시 시도</button>}
      </div>
    );
  }
  if (kind === "denied") {
    return (
      <div role="alert" className={`rounded-2xl border border-slate-200 bg-white text-center text-sm text-slate-600 ${pad}`}>
        <Lock className="mx-auto h-5 w-5 text-slate-400" aria-hidden />
        <p className="mt-2 font-semibold text-slate-800">{title ?? "이 화면을 볼 권한이 없습니다."}</p>
        {children && <div className="mx-auto mt-1 max-w-md leading-relaxed">{children}</div>}
      </div>
    );
  }
  return (
    <div className={`rounded-2xl border border-slate-200 bg-white text-center text-sm text-slate-500 ${pad}`}>
      {title && <p className="font-semibold text-slate-700">{title}</p>}
      {children && <div className={`mx-auto max-w-lg leading-relaxed ${title ? "mt-1" : ""}`}>{children}</div>}
    </div>
  );
}
