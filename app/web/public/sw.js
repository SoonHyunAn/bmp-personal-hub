/* BMP 서비스 워커 — 앱 알림(웹 푸시)만 받는다. 화면 파일을 저장(캐시)하지 않는다(늘 최신 화면). */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: "BMP", body: e.data ? e.data.text() : "" }; }
  e.waitUntil(self.registration.showNotification(d.title || "BMP", {
    body: d.body || "",
    tag: d.tag,
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    data: { url: d.url || "/notifications" },
  }));
});

/** 알림을 누르면 그 위치로 — 열린 BMP 창이 있으면 그 창을 옮기고, 없으면 새로 연다 */
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "/notifications", self.location.origin).href;
  e.waitUntil((async () => {
    // iOS 는 꺼진 앱을 열 때 openWindow 주소를 무시하고 첫 화면을 여는 일이 있어, 갈 곳을 적어 두고 화면이 읽어 간다(DeepLink)
    try { await (await caches.open("bmp-nav")).put("/__pending-nav", new Response(JSON.stringify({ url, at: Date.now() }))); } catch { /* 저장 못 해도 아래로 */ }
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin !== self.location.origin) continue;
      await w.focus();
      // 화면 안 길찾기로 옮긴다(새로 읽지 않음) — 화면이 못 받으면 주소로 이동
      w.postMessage({ type: "bmp-open", url });
      return;
    }
    await self.clients.openWindow(url);
  })());
});
