/** 앱 알림(웹 푸시) — 서비스 워커 등록, 이 기기 구독·해제 */
import { api } from "./api";

export const pushSupported = () => typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
/** 아이폰은 홈 화면에 추가한 BMP(독립 실행)에서만 알림을 받을 수 있다 */
export const isStandalone = () => typeof window !== "undefined" && (window.matchMedia?.("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true);
export const isIos = () => typeof navigator !== "undefined" && /iPhone|iPad|iPod/.test(navigator.userAgent);

export function registerSw() {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("/sw.js").catch(() => { /* 없어도 화면은 돈다 */ });
}

const b64 = (s: string) => { const p = "=".repeat((4 - (s.length % 4)) % 4); const raw = atob((s + p).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(raw, (c) => c.charCodeAt(0)); };

/** 이 기기의 지금 구독(없으면 null) */
export async function currentSub(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription()) ?? null;
}

/** 알림 허용을 묻고 구독 — 반드시 버튼 누름 안에서 불러야 한다(아이폰) */
export async function subscribe(publicKey: string, label: string) {
  if (!pushSupported()) throw new Error("이 브라우저는 앱 알림을 받을 수 없습니다.");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error("알림이 허용되지 않았습니다. 폰 설정 > 알림 > BMP 에서 켜 주세요.");
  const reg = (await navigator.serviceWorker.getRegistration()) ?? (await navigator.serviceWorker.register("/sw.js"));
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(publicKey) });
  await api.send("POST", "/api/push/subscribe", { sub: sub.toJSON(), label });
  return sub;
}

export async function unsubscribe() {
  const sub = await currentSub();
  if (!sub) return;
  await api.send("POST", "/api/push/unsubscribe", { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}

/** 기기 이름 추정(목록 표시용) */
export const deviceLabel = () => {
  const ua = navigator.userAgent;
  return /iPhone/.test(ua) ? "아이폰" : /iPad/.test(ua) ? "아이패드" : /Android/.test(ua) ? (/SM-|Samsung/i.test(ua) ? "갤럭시" : "안드로이드") : /Windows/.test(ua) ? "PC(Windows)" : /Mac/.test(ua) ? "Mac" : "기기";
};
