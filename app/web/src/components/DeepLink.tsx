import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { api, queryClient } from "../api";

/**
 * 알림으로 열었을 때(2026-11-20):
 *  - ?note=번호 → 그 알림을 읽음으로 하고 주소에서 뺀다
 *  - #앵커 → 그 요소가 화면에 그려질 때까지 기다렸다가(최대 8초) 가운데로 스크롤하고 잠깐 강조한다
 *  - 서비스 워커가 보낸 'bmp-open' → 새로 읽지 않고 화면 안에서 그 주소로 옮긴다
 */
export function DeepLink() {
  const loc = useLocation();
  const nav = useNavigate();
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const go = (raw: string) => {
      const u = new URL(raw, location.origin);
      if (u.origin === location.origin) nav(`${u.pathname}${u.search}${u.hash}`);
    };
    // 서비스 워커가 적어 둔 '알림으로 갈 곳'(1분 안의 것만) — 읽으면 지운다. 메시지와 둘 다 와도 같은 곳이라 무해
    const pending = async () => {
      if (document.hidden || !("caches" in window)) return;
      try {
        const c = await caches.open("bmp-nav");
        const r = await c.match("/__pending-nav");
        if (!r) return;
        await c.delete("/__pending-nav");
        const p = (await r.json()) as { url: string; at: number };
        if (Date.now() - p.at < 60_000) go(p.url);
      } catch { /* 없으면 그만 */ }
    };
    void pending();
    const on = (e: MessageEvent) => { if (e.data?.type === "bmp-open") { go(String(e.data.url)); void caches?.open("bmp-nav").then((c) => c.delete("/__pending-nav")).catch(() => {}); } };
    navigator.serviceWorker.addEventListener("message", on);
    document.addEventListener("visibilitychange", pending);
    return () => { navigator.serviceWorker.removeEventListener("message", on); document.removeEventListener("visibilitychange", pending); };
  }, [nav]);
  useEffect(() => {
    const sp = new URLSearchParams(loc.search);
    const note = Number(sp.get("note"));
    if (note) {
      void api.send("POST", "/api/notifications/read", { ids: [note] }).then(() => queryClient.invalidateQueries({ queryKey: ["notifications"] })).catch(() => {});
      sp.delete("note");
      const q = sp.toString();
      nav(`${loc.pathname}${q ? `?${q}` : ""}${loc.hash}`, { replace: true });
      return;
    }
    const id = decodeURIComponent(loc.hash.slice(1));
    if (!id) return;
    let tries = 0;
    const t = setInterval(() => {
      const el = document.getElementById(id);
      if (el) {
        clearInterval(t);
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        el.classList.add("deeplink-flash");
        setTimeout(() => el.classList.remove("deeplink-flash"), 2400);
      } else if (++tries > 40) clearInterval(t);
    }, 200);
    return () => clearInterval(t);
  }, [loc.pathname, loc.search, loc.hash, nav]);
  return null;
}
