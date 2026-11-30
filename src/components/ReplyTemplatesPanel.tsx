import { useEffect, useState } from "react";
import { Loader2, Plus, Save, Trash2 } from "lucide-react";
import type { ReplyTemplate } from "./StaffReportPanel";

interface Props {
  templates: ReplyTemplate[];
  onSaved: (templates: ReplyTemplate[]) => void;
}

const KINDS: { kind: ReplyTemplate["kind"]; title: string; hint: string }[] = [
  { kind: "note", title: "처리 메모", hint: "공개 — 신고 상세의 \"처리 결과\"에 누구나 봐요" },
  { kind: "reply", title: "신고한 학생에게 답변", hint: "신고한 학생에게만 보여요" },
];

const MAX = 40;

/**
 * 자주 쓰는 문구 관리 (운영진). 신고 처리 패널의 "자주 쓰는 문구 넣기" 목록에 나온다.
 * 운영진 모두가 같은 목록을 쓰고, 저장 버튼을 눌러야 반영된다.
 */
export function ReplyTemplatesPanel({ templates, onSaved }: Props) {
  const [draft, setDraft] = useState<ReplyTemplate[]>(templates);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => { setDraft(templates); }, [templates]);

  const dirty = JSON.stringify(draft) !== JSON.stringify(templates);
  const update = (id: string, text: string) => setDraft((list) => list.map((item) => item.id === id ? { ...item, text } : item));
  const remove = (id: string) => setDraft((list) => list.filter((item) => item.id !== id));
  const add = (kind: ReplyTemplate["kind"]) => setDraft((list) => [...list, { id: `new-${Date.now().toString(36)}`, kind, text: "" }]);

  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const res = await fetch("/api/staff/reply-templates", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ templates: draft.filter((item) => item.text.trim()) }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || "문구를 저장하지 못했습니다.");
      onSaved(json.data);
      setMessage({ ok: true, text: "저장했습니다. 신고 처리 패널에서 바로 쓸 수 있어요." });
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : "문구를 저장하지 못했습니다." });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <p className="text-sm leading-relaxed text-slate-600">신고 처리 패널의 처리 메모와 학생 답변 아래 <strong>"자주 쓰는 문구 넣기"</strong>에서 골라 넣을 수 있어요. 운영진과 교사 모두 같은 목록을 씁니다. 문구는 {MAX}개까지, 하나에 300자까지 저장할 수 있어요.</p>
      {KINDS.map(({ kind, title, hint }) => {
        const list = draft.filter((item) => item.kind === kind);
        return (
          <section key={kind} className="rounded-2xl border border-slate-200 bg-white">
            <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 px-5 py-3.5">
              <h2 className="text-[15px] font-bold text-slate-900">{title} <span className="text-sm font-normal text-slate-500">{list.length}개</span></h2>
              <span className="text-xs text-slate-500">{hint}</span>
            </header>
            <ul className="divide-y divide-slate-100">
              {list.length === 0 && <li className="px-5 py-4 text-sm text-slate-400">아직 문구가 없어요.</li>}
              {list.map((item) => (
                <li key={item.id} className="flex items-start gap-2 px-5 py-3">
                  <textarea value={item.text} onChange={(event) => update(item.id, event.target.value)} maxLength={300} rows={2} aria-label={`${title} 문구`} className="min-w-0 flex-1 px-3 py-2 text-sm" placeholder="문구를 입력하세요" />
                  <button type="button" onClick={() => remove(item.id)} aria-label="문구 지우기" className="mt-1 rounded-lg p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-600"><Trash2 className="h-4 w-4" /></button>
                </li>
              ))}
            </ul>
            <div className="border-t border-slate-100 px-5 py-3">
              <button type="button" onClick={() => add(kind)} disabled={draft.length >= MAX} className="inline-flex items-center gap-1.5 text-sm font-semibold text-blue-700 hover:underline disabled:opacity-40"><Plus className="h-4 w-4" />문구 추가</button>
            </div>
          </section>
        );
      })}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => void save()} disabled={saving || !dirty} className="inline-flex items-center gap-2 rounded-xl bg-blue-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50">{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}문구 저장</button>
        {dirty && !saving && <button type="button" onClick={() => setDraft(templates)} className="text-sm font-semibold text-slate-500 hover:text-slate-800">바꾼 내용 되돌리기</button>}
        {message && <p role={message.ok ? "status" : "alert"} className={`text-sm ${message.ok ? "text-emerald-700" : "text-rose-700"}`}>{message.text}</p>}
      </div>
    </div>
  );
}
