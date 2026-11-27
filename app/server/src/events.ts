import { EventEmitter } from "node:events";
import { db, getSetting, now } from "./db.js";

/** 화면으로 실시간 전달할 이벤트(SSE). */
export const bus = new EventEmitter();
bus.setMaxListeners(50);

export type BusEvent =
  | { type: "notification"; id: number; kind?: string; title?: string; body?: string | null }
  | { type: "activity" }
  | { type: "job"; job: unknown }
  | { type: "mail" }
  | { type: "mail-sync"; progress: unknown };

export function emit(e: BusEvent) {
  bus.emit("event", e);
}

/** 전광판(최근 활동)에 한 줄 남긴다. */
export function activity(kind: string, text: string, link?: string) {
  db.prepare("INSERT INTO activity (at, kind, text, link) VALUES (?, ?, ?, ?)").run(now(), kind, text, link ?? null);
  db.prepare("DELETE FROM activity WHERE id NOT IN (SELECT id FROM activity ORDER BY id DESC LIMIT 500)").run();
  emit({ type: "activity" });
}

/** 알림을 남긴다. dedupe 가 같으면 다시 만들지 않는다(같은 이벤트 중복 알림 금지). */
// 알림은 사람별(2026-11-19) — who 없으면 주인. 예전 알림은 주인 것
const ownerOfAlerts = () => (getSetting<{ logins?: string[] }>("remote", {}).logins?.[0] ?? "owner").toLowerCase();
try { db.exec("ALTER TABLE notifications ADD COLUMN who TEXT"); } catch { /* 이미 있음 */ }
db.prepare("UPDATE notifications SET who = ? WHERE who IS NULL").run(ownerOfAlerts());
export function notify(kind: string, title: string, body?: string, link?: string, dedupe?: string, who?: string) {
  const r = db
    .prepare("INSERT OR IGNORE INTO notifications (kind, title, body, link, dedupe, created_at, who) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(kind, title, body ?? null, link ?? null, dedupe ?? null, now(), (who ?? ownerOfAlerts()).toLowerCase());
  if (!r.changes) return;
  emit({ type: "notification", id: Number(r.lastInsertRowid), kind, title, body: body ?? null });
  const id = Number(r.lastInsertRowid);
  for (const h of notifyHooks) try { h({ id, kind, title, body, link, who }); } catch { /* 바깥 전달 실패는 알림 자체를 막지 않는다 */ }
}

/** 알림을 바깥(앱 알림)으로도 보내는 훅. */
/** who: 그 사람(로그인) 것 — 없으면 주인 */
export const notifyHooks: ((n: { id: number; kind: string; title: string; body?: string; link?: string; who?: string }) => void)[] = [];
