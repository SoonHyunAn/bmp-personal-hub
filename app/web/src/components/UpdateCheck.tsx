import { useEffect } from "react";

/** 새 화면 빌드가 올라왔는지 본다(index.html 의 번들 이름 비교). 바뀌었으면 바로 새로고침 */
const mine = () => document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/index-"]')?.src.match(/index-[\w-]+\.js/)?.[0] ?? null;

export function UpdateCheck() {
  useEffect(() => {
    const cur = mine();
    if (!cur) return; // 개발 서버
    let busy = false;
    const check = async () => {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const html = await fetch("/", { cache: "no-store" }).then((r) => r.text());
        const next = html.match(/index-[\w-]+\.js/)?.[0];
        if (next && next !== cur) window.location.reload();
      } catch { /* 서버가 잠깐 꺼짐 — 다음에 다시 */ } finally { busy = false; }
    };
    const t = setInterval(check, 5 * 60_000);
    const vis = () => { if (!document.hidden) void check(); };
    document.addEventListener("visibilitychange", vis);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", vis); };
  }, []);
  return null;
}
