import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CornerDownLeft, Search } from "lucide-react";

type Cmd = { id: string; label: string; hint: string; run: () => void };

/** Ctrl+K — 어디서든 이동·동작을 키보드로. */
export function CommandPalette() {
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setOpen((v) => !v); setQ(""); setIdx(0); }
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => { if (open) setTimeout(() => input.current?.focus(), 0); }, [open]);

  const go = (to: string) => () => { nav(to); setOpen(false); };
  const all: Cmd[] = useMemo(() => [
    { id: "home", label: "홈", hint: "이동", run: go("/") },
    { id: "mail", label: "메일함", hint: "이동", run: go("/mail") },
    { id: "unread", label: "안 읽은 메일만", hint: "메일", run: go("/mail?unread=1") },
    { id: "rules", label: "메일 자동 필터 (옮기기·보관·삭제)", hint: "메일", run: go("/mail/rules") },
    { id: "assistant", label: "비서 — 아침 브리핑", hint: "이동", run: go("/assistant") },
    { id: "mailguard", label: "메일 보호 — 광고·위험 메일", hint: "이동", run: go("/mail/guard") },
    { id: "diary", label: "일기", hint: "이동", run: go("/diary") },
    { id: "nav", label: "메뉴 순서·숨김", hint: "설정", run: go("/settings#nav") },
    { id: "todos", label: "할 일", hint: "이동", run: go("/assistant/todos") },
    { id: "watch", label: "사이트 감시", hint: "이동", run: go("/assistant/watch") },
    { id: "teach", label: "메일 가르치기", hint: "이동", run: go("/mail/teach") },
    { id: "maillog", label: "메일 처리 기록", hint: "이동", run: go("/mail/log") },
    { id: "bills", label: "구독·청구", hint: "이동", run: go("/mail/bills") },
    { id: "news", label: "뉴스", hint: "이동", run: go("/news") },
    { id: "settings", label: "설정", hint: "이동", run: go("/settings") },
    { id: "accounts", label: "메일 계정 연결", hint: "설정", run: go("/settings#mail") },
    { id: "calendar", label: "캘린더", hint: "이동", run: go("/calendar") },
    { id: "memo", label: "메모", hint: "이동", run: go("/memo") },
    { id: "photos", label: "사진첩", hint: "이동", run: go("/photos") },
    { id: "pc", label: "PC 지킴이", hint: "이동", run: go("/pc") },
  ], []); // eslint-disable-line react-hooks/exhaustive-deps

  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (t ? all.filter((c) => `${c.label} ${c.hint}`.toLowerCase().includes(t)) : all).slice(0, 12);
  }, [all, q]);
  useEffect(() => setIdx(0), [q]);
  if (!open) return null;
  return (
    <div className="palette-backdrop" onMouseDown={() => setOpen(false)}>
      <div className="palette" role="dialog" aria-label="명령 팔레트" onMouseDown={(e) => e.stopPropagation()}>
        <div className="palette-input">
          <Search size={18} aria-hidden />
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="어디로 갈까요? 메일, 캘린더, 설정…" aria-label="명령 검색"
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setIdx((i) => Math.min(list.length - 1, i + 1)); }
              if (e.key === "ArrowUp") { e.preventDefault(); setIdx((i) => Math.max(0, i - 1)); }
              if (e.key === "Enter") { e.preventDefault(); list[idx]?.run(); }
            }} />
          <kbd>Esc</kbd>
        </div>
        <ul role="listbox">
          {!list.length && <li className="palette-empty">맞는 항목이 없습니다.</li>}
          {list.map((c, i) => (
            <li key={c.id} role="option" aria-selected={i === idx} className={i === idx ? "active" : undefined} onMouseEnter={() => setIdx(i)} onClick={c.run}>
              <span>{c.label}</span>
              <span className="palette-hint">{c.hint}</span>
              {i === idx && <CornerDownLeft size={14} aria-hidden />}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
