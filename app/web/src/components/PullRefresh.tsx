import { useEffect, useRef, useState } from "react";
import { RotateCw } from "lucide-react";

/**
 * 위로 당겨 새로고침(2026-11-20) — 홈 화면 앱(아이폰 standalone)에는 브라우저 새로고침이 없어서 모든 화면에 붙인다.
 * 손가락이 닿은 곳부터 위로 올라가며 스크롤된 상자가 하나라도 있으면(맨 위가 아니면) 동작하지 않는다.
 * 터미널·대화상자·입력칸 안에서는 동작하지 않는다.
 */
const LIMIT = 70;
export function PullRefresh() {
  const [pull, setPull] = useState(0);
  const st = useRef<{ y: number; x: number; on: boolean } | null>(null);
  const cur = useRef(0);
  useEffect(() => {
    const atTop = (el: Element | null) => {
      for (let e = el; e && e !== document.documentElement; e = e.parentElement) {
        if (e.closest(".xterm, [role=dialog], .sheet, input, textarea, select, [contenteditable=true]")) return false;
        if (e.scrollTop > 0) return false;
      }
      return window.scrollY <= 0;
    };
    const start = (ev: TouchEvent) => {
      if (ev.touches.length !== 1) { st.current = null; return; }
      const t = ev.touches[0];
      st.current = atTop(ev.target as Element) ? { y: t.clientY, x: t.clientX, on: false } : null;
    };
    const move = (ev: TouchEvent) => {
      const s = st.current; if (!s) return;
      const t = ev.touches[0];
      const dy = t.clientY - s.y, dx = Math.abs(t.clientX - s.x);
      if (!s.on) {
        if (dy < 8) { if (dy < -4 || dx > 12) st.current = null; return; }
        if (dx > dy) { st.current = null; return; }
        s.on = true;
      }
      cur.current = Math.min(LIMIT * 1.6, (dy - 8) * 0.5);
      setPull(cur.current);
    };
    const end = () => {
      const go = st.current?.on && cur.current >= LIMIT;
      st.current = null; cur.current = 0;
      if (go) { setPull(LIMIT); window.location.reload(); } else setPull(0);
    };
    document.addEventListener("touchstart", start, { passive: true });
    document.addEventListener("touchmove", move, { passive: true });
    document.addEventListener("touchend", end);
    document.addEventListener("touchcancel", end);
    return () => {
      document.removeEventListener("touchstart", start);
      document.removeEventListener("touchmove", move);
      document.removeEventListener("touchend", end);
      document.removeEventListener("touchcancel", end);
    };
  }, []);
  if (!pull) return null;
  const ready = pull >= LIMIT;
  return (
    <div className="ptr" style={{ transform: `translate(-50%, ${pull - 40}px)` }} aria-live="polite">
      <RotateCw size={18} aria-hidden style={{ transform: `rotate(${pull * 4}deg)` }} />
      <span>{ready ? "놓으면 새로고침" : "당겨서 새로고침"}</span>
    </div>
  );
}
