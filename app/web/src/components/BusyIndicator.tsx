import { useEffect, useState } from "react";
import { busy } from "../api";

/**
 * 서버와 주고받는 중이면 화면 맨 위 얇은 막대 + 오른쪽 아래 작은 표시.
 * 저장·변경(send)은 0.15초, 읽기(get)는 0.4초 넘게 걸릴 때만 보여 깜빡이지 않게 한다.
 */
export function BusyIndicator() {
  const [state, setState] = useState<"send" | "get" | null>(null);
  useEffect(() => {
    let t: number | undefined;
    const update = () => {
      window.clearTimeout(t);
      const want = busy.send > 0 ? "send" : busy.get > 0 ? "get" : null;
      if (!want) { setState(null); return; }
      t = window.setTimeout(() => setState(busy.send > 0 ? "send" : busy.get > 0 ? "get" : null), want === "send" ? 150 : 400);
    };
    busy.subs.add(update);
    return () => { busy.subs.delete(update); window.clearTimeout(t); };
  }, []);
  if (!state) return null;
  return (
    <>
      <div className="busy-bar" aria-hidden><i /></div>
      <div className="busy-pill" role="status" aria-live="polite"><span className="busy-spin" aria-hidden />{state === "send" ? "처리 중…" : "불러오는 중…"}</div>
    </>
  );
}
