/**
 * 앱 알림(웹 푸시, 2026-11-20) — 홈 화면에 추가한 BMP(아이폰 iOS 16.4+·갤럭시 Chrome)로 잠금 화면 알림을 보낸다.
 * 앱을 닫아도 온다(애플·구글 알림 서버가 전달, 내용은 암호화).
 *  - 사람별: 기기 구독은 그 기기의 사람(whoOf)에 묶이고, 알림은 그 사람 기기로만 간다.
 *  - 사람별 설정: 받을 알림 종류, 야간에 안 받기(시간대, 급한 것은 예외 선택).
 *  - 알림을 누르면 그 알림의 위치(link, #앵커면 그 자리까지 스크롤)로 연다.
 */
import webpush from "web-push";
import type { FastifyInstance } from "fastify";
import { db, getSetting, now, setSetting } from "./db.js";
import { decrypt, encrypt } from "./secrets.js";
import { HttpError } from "./fsguard.js";
import { notifyHooks } from "./events.js";
import { ownerLogin, whoOf } from "./profiles.js";

db.exec(`CREATE TABLE IF NOT EXISTS push_subs (id INTEGER PRIMARY KEY AUTOINCREMENT, who TEXT NOT NULL, endpoint TEXT NOT NULL UNIQUE, keys TEXT NOT NULL,
  label TEXT, created_at TEXT NOT NULL, last_ok TEXT, last_error TEXT)`);

/** 알림 종류 — 화면 이름 */
export const PUSH_KINDS: [string, string][] = [
  ["brief", "아침 브리핑"], ["urgent", "급한 메일·긴급"], ["todo", "할 일"],   ["mail", "메일"], ["photos", "사진 자동올리기"], ["pc", "PC 지킴이"],
  ["watch", "감시 알림"], ["error", "오류"],
];
type Prefs = { kinds: Record<string, boolean>; quiet: { on: boolean; from: string; to: string; urgent: boolean } };
const OWNER_ON = ["brief", "urgent", "todo", "photos", "pc", "watch"];
const OTHER_ON = ["brief", "urgent", "todo", "chore", "photos"];
const defaults = (who: string): Prefs => ({
  kinds: Object.fromEntries(PUSH_KINDS.map(([k]) => [k, (who === ownerLogin() ? OWNER_ON : OTHER_ON).includes(k)])),
  quiet: { on: true, from: "23:00", to: "07:00", urgent: true },
});
const prefsOf = (who: string): Prefs => {
  const d = defaults(who), s = getSetting<Record<string, Partial<Prefs>>>("pushPrefs", {})[who] ?? {};
  return { kinds: { ...d.kinds, ...(s.kinds ?? {}) }, quiet: { ...d.quiet, ...(s.quiet ?? {}) } };
};

/** VAPID 키 — 처음 한 번 만들고(개인 키는 암호화해 저장) 계속 쓴다. 바꾸면 모든 기기가 다시 구독해야 한다 */
function vapid() {
  let v = getSetting<{ pub: string; privEnc: string } | null>("pushVapid", null);
  if (!v) { const k = webpush.generateVAPIDKeys(); v = { pub: k.publicKey, privEnc: encrypt(k.privateKey) }; setSetting("pushVapid", v); }
  return { pub: v.pub, priv: decrypt(v.privEnc) };
}
let ready = false;
function setup() {
  if (ready) return;
  const v = vapid();
  webpush.setVapidDetails("mailto:bmp-push@example.com", v.pub, v.priv); // 애플 푸시는 localhost·.invalid 주소면 403 BadJwtToken
  ready = true;
}

/** 지금 야간(조용한 시간)인가 — from > to 면 자정을 넘는 구간 */
function inQuiet(q: Prefs["quiet"], d = new Date()) {
  if (!q.on) return false;
  const m = d.getHours() * 60 + d.getMinutes();
  const t = (s: string) => { const [h, mi] = s.split(":").map(Number); return (h || 0) * 60 + (mi || 0); };
  const a = t(q.from), b = t(q.to);
  return a === b ? false : a < b ? m >= a && m < b : m >= a || m < b;
}

type Sub = { id: number; who: string; endpoint: string; keys: string };
async function sendTo(who: string, payload: { title: string; body?: string; url: string; tag?: string; kind: string }) {
  setup();
  const subs = db.prepare("SELECT id, who, endpoint, keys FROM push_subs WHERE who = ?").all(who) as Sub[];
  let ok = 0;
  for (const s of subs) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: JSON.parse(s.keys) }, JSON.stringify(payload), { TTL: 24 * 3600, urgency: payload.kind === "urgent" ? "high" : "normal" });
      db.prepare("UPDATE push_subs SET last_ok = ?, last_error = NULL WHERE id = ?").run(now(), s.id);
      ok++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      // 기기에서 알림을 끄거나 앱을 지우면 404·410 — 구독을 지운다
      if (code === 404 || code === 410) db.prepare("DELETE FROM push_subs WHERE id = ?").run(s.id);
      else db.prepare("UPDATE push_subs SET last_error = ? WHERE id = ?").run(`${code ?? ""} ${(e as Error).message}`.slice(0, 200), s.id);
    }
  }
  return { ok, total: subs.length };
}

export function startPush() {
  notifyHooks.push((n) => {
    const who = (n.who ?? ownerLogin()).toLowerCase();
    const p = prefsOf(who);
    if (!p.kinds[n.kind]) return;
    if (inQuiet(p.quiet) && !(p.quiet.urgent && n.kind === "urgent")) return; // 야간엔 보내지 않음(알림 목록에는 남음)
    if (!(db.prepare("SELECT 1 FROM push_subs WHERE who = ? LIMIT 1").get(who))) return;
    // 누르면 그 위치로 — note=번호 를 붙여 열면 읽음 처리, #앵커는 그 자리까지 스크롤
    const [base, hash] = (n.link || "/notifications").split("#");
    const url = `${base}${base.includes("?") ? "&" : "?"}note=${n.id}${hash ? `#${hash}` : ""}`;
    void sendTo(who, { title: n.title, body: n.body?.slice(0, 300), url, tag: `${n.kind}-${n.id}`, kind: n.kind }).catch(() => {});
  });
}

export function registerPush(app: FastifyInstance) {
  app.get("/api/push", async (req) => {
    const who = whoOf(req);
    return {
      publicKey: vapid().pub, kinds: PUSH_KINDS, prefs: prefsOf(who), who,
      subs: db.prepare("SELECT id, label, created_at, last_ok, last_error FROM push_subs WHERE who = ? ORDER BY id").all(who),
    };
  });
  app.post<{ Body: { sub: { endpoint: string; keys: { p256dh: string; auth: string } }; label?: string } }>("/api/push/subscribe", async (req) => {
    const s = req.body.sub;
    if (!s?.endpoint || !/^https:\/\//.test(s.endpoint) || !s.keys?.p256dh || !s.keys?.auth) throw new HttpError(400, "알림 구독 정보가 올바르지 않습니다.");
    const who = whoOf(req);
    db.prepare("INSERT INTO push_subs (who, endpoint, keys, label, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET who = excluded.who, keys = excluded.keys, label = excluded.label")
      .run(who, s.endpoint, JSON.stringify(s.keys), String(req.body.label ?? "").slice(0, 60) || null, now());
    return { ok: true };
  });
  app.post<{ Body: { endpoint: string } }>("/api/push/unsubscribe", async (req) => {
    db.prepare("DELETE FROM push_subs WHERE endpoint = ? AND who = ?").run(String(req.body.endpoint ?? ""), whoOf(req));
    return { ok: true };
  });
  app.delete<{ Params: { id: string } }>("/api/push/subs/:id", async (req) => {
    db.prepare("DELETE FROM push_subs WHERE id = ? AND who = ?").run(Number(req.params.id), whoOf(req));
    return { ok: true };
  });
  app.put<{ Body: Partial<Prefs> }>("/api/push/prefs", async (req) => {
    const who = whoOf(req), cur = prefsOf(who), b = req.body;
    const hm = (x: unknown, d: string) => (typeof x === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(x) ? x : d);
    const next: Prefs = {
      kinds: { ...cur.kinds, ...Object.fromEntries(Object.entries(b.kinds ?? {}).filter(([k, v]) => PUSH_KINDS.some(([x]) => x === k) && typeof v === "boolean")) },
      quiet: b.quiet ? { on: b.quiet.on ?? cur.quiet.on, from: hm(b.quiet.from, cur.quiet.from), to: hm(b.quiet.to, cur.quiet.to), urgent: b.quiet.urgent ?? cur.quiet.urgent } : cur.quiet,
    };
    setSetting("pushPrefs", { ...getSetting<Record<string, Prefs>>("pushPrefs", {}), [who]: next });
    return next;
  });
  app.post("/api/push/test", async (req) => {
    const r = await sendTo(whoOf(req), { title: "BMP 알림 시험", body: "이 알림이 보이면 앱 알림이 됩니다. 누르면 알림 목록으로 갑니다.", url: "/notifications", tag: `test-${Date.now()}`, kind: "test" });
    if (!r.total) throw new HttpError(400, "이 사람에게 연결된 기기가 없습니다. 먼저 '이 기기에서 알림 받기'를 누르세요.");
    return r;
  });
}
