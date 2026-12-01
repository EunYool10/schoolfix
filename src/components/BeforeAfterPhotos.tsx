import { useState } from "react";
import { Camera } from "lucide-react";
import type { ReportPhoto } from "../types";
import { ImageLightboxModal } from "./ImageLightboxModal";

interface Props {
  /** 학생이 올린 신고 사진 (고치기 전). 공개 보류 중이면 비워서 넘긴다. */
  before: ReportPhoto[];
  /** 운영진·교사가 올린 고친 뒤 사진 */
  after: ReportPhoto[];
  onViewerChange?: (open: boolean) => void;
}

/**
 * 고친 뒤 사진 — 고치기 전 사진이 있으면 나란히 놓아 비교하게 한다.
 * 각 칸은 그쪽 첫 사진을 크게 보여 주고, 누르면 그쪽 사진을 모두 넘겨 볼 수 있다.
 */
export function BeforeAfterPhotos({ before, after, onViewerChange }: Props) {
  const [viewer, setViewerState] = useState<{ images: ReportPhoto[]; index: number } | null>(null);
  const setViewer = (next: { images: ReportPhoto[]; index: number } | null) => {
    setViewerState(next);
    onViewerChange?.(next !== null);
  };
  if (after.length === 0) return null;

  const tile = (label: string, photos: ReportPhoto[], tone: string) => (
    <figure className="min-w-0">
      <button type="button" onClick={() => setViewer({ images: photos, index: 0 })} aria-label={`${label} 크게 보기`} className="block w-full cursor-zoom-in overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
        <img src={photos[0].url} alt={label} loading="lazy" className="aspect-[4/3] w-full object-cover" />
      </button>
      <figcaption className={`mt-1 text-xs font-bold ${tone}`}>{label}{photos.length > 1 ? <span className="font-normal text-slate-400"> · {photos.length}장</span> : null}</figcaption>
    </figure>
  );

  return (
    <div className="space-y-1.5">
      <span className="flex items-center gap-1.5 text-xs font-bold text-slate-700"><Camera className="h-3.5 w-3.5 text-emerald-600" />고친 뒤 사진</span>
      <div className={`grid gap-2 ${before.length > 0 ? "grid-cols-2" : "grid-cols-1 sm:max-w-sm"}`}>
        {before.length > 0 && tile("고치기 전", before, "text-slate-500")}
        {tile("고친 뒤", after, "text-emerald-700")}
      </div>
      <ImageLightboxModal isOpen={viewer !== null} onClose={() => setViewer(null)} images={viewer?.images ?? []} startIndex={viewer?.index ?? 0} />
    </div>
  );
}
