/**
 * 비서 기능 (SNS 벤치마크 2026-11-15 제안) — 모두 토큰 0.
 * 아침 브리핑 · 할 일 수집함 · 사이트·키워드 감시 · 읽기 전용 스위치
 */
import { mailScope, ownerLogin, profileOf, whoOf } from "./profiles.js";
import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import { db, getSetting, now, setSetting } from "./db.js";
import { activity, notify } from "./events.js";
import { HttpError } from "./fsguard.js";
import { bills, urgentUnread } from "./mail.js";
import { todayEvents } from "./notes.js";

db.exec(`
CREATE TABLE IF NOT EXISTS todos (
  id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, due TEXT, remind_at TEXT, reminded INTEGER NOT NULL DEFAULT 0,
  done_at TEXT, source TEXT, link TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS watches (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, url TEXT NOT NULL, mode TEXT NOT NULL, keywords TEXT,
  interval_min INTEGER NOT NULL DEFAULT 360, enabled INTEGER NOT NULL DEFAULT 1, last_check TEXT, last_hash TEXT,
  last_text TEXT, last_error TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS watch_hits (
  id INTEGER PRIMARY KEY AUTOINCREMENT, watch_id INTEGER NOT NULL REFERENCES watches(id) ON DELETE CASCADE,
  at TEXT NOT NULL, summary TEXT NOT NULL);
`);

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

// ───────── 사이트·키워드 감시
type Watch = { id: number; name: string; url: string; mode: "change" | "keyword"; keywords: string | null; interval_min: number; enabled: number; last_check: string | null; last_hash: string | null; last_text: string | null; last_error: string | null };

const pageText = (html: string) => html
  .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ")
  .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, "\n")
  .replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter((l) => l.length > 1).join("\n");

function checkUrl(raw: string) {
  let u: URL;
  try { u = new URL(raw); } catch { throw new HttpError(400, "주소 형식이 올바르지 않습니다."); }
  if (!/^https?:$/.test(u.protocol)) throw new HttpError(400, "http/https 주소만 감시할 수 있습니다.");
  if (/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[?::1)/i.test(u.hostname)) throw new HttpError(400, "내 PC·내부망 주소는 감시할 수 없습니다.");
  return u.toString();
}

export async function fetchPage(url: string) {
  const r = await fetch(checkUrl(url), { headers: { "user-agent": "Mozilla/5.0 (BMP personal watcher)" }, redirect: "follow", signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const html = (await r.text()).slice(0, 2_000_000);
  return { html, text: pageText(html).slice(0, 300_000), title: html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() ?? null };
}

async function runWatch(w: Watch) {
  try {
    const { text } = await fetchPage(w.url);
    const hash = crypto.createHash("sha256").update(text).digest("hex");
    let summary: string | null = null;
    if (w.mode === "keyword") {
      const kws = (w.keywords ?? "").split(",").map((k) => k.trim()).filter(Boolean);
      const lines = text.split("\n");
      const before = new Set((w.last_text ?? "").split("\n"));
      const fresh = lines.filter((l) => !before.has(l) && kws.some((k) => l.toLowerCase().includes(k.toLowerCase())));
      if (w.last_text !== null && fresh.length) summary = fresh.slice(0, 5).join(" / ").slice(0, 400);
    } else if (w.last_hash && w.last_hash !== hash) {
      const before = new Set((w.last_text ?? "").split("\n"));
      const added = text.split("\n").filter((l) => !before.has(l));
      summary = added.length ? `새 내용: ${added.slice(0, 5).join(" / ").slice(0, 400)}` : "내용이 바뀌었습니다(줄이 지워짐).";
    }
    db.prepare("UPDATE watches SET last_check = ?, last_hash = ?, last_text = ?, last_error = NULL WHERE id = ?").run(now(), hash, text, w.id);
    if (summary) {
      db.prepare("INSERT INTO watch_hits (watch_id, at, summary) VALUES (?, ?, ?)").run(w.id, now(), summary);
      notify("watch", `감시: ${w.name}`, summary, "/assistant/watch", `watch-${w.id}-${hash.slice(0, 12)}`);
    }
    return summary;
  } catch (e) {
    db.prepare("UPDATE watches SET last_check = ?, last_error = ? WHERE id = ?").run(now(), (e as Error).message, w.id);
    return null;
  }
}

// ───────── 아침 브리핑
export type BriefConf = { enabled: boolean; time: string; items: Record<string, boolean> };
// 할 일은 사람(Tailscale 로그인)별 — 2026-11-18. 예전 할 일은 주인 것
try { db.exec("ALTER TABLE todos ADD COLUMN owner TEXT"); } catch { /* 이미 있음 */ }
db.prepare("UPDATE todos SET owner = ? WHERE owner IS NULL").run(ownerLogin());
const BRIEF_ITEMS = ["events", "todos", "urgent", "watches", "bills", "failures"] as const;
const briefConf = (): BriefConf => {
  const c = getSetting<Partial<BriefConf>>("briefing", {});
  return { enabled: c.enabled ?? true, time: c.time ?? "08:30", items: { ...Object.fromEntries(BRIEF_ITEMS.map((k) => [k, true])), ...(c.items ?? {}) } };
};

/** only: 이 계정(휴대폰 프로필)이 고른 항목만 — 없으면 전역 설정대로 */
/** 주인이 아닌 계정(가족 휴대폰) 브리핑에 쓸 수 있는 항목 — 나머지는 끔 */
export const OTHER_BRIEF = ["events", "todos", "urgent"];
/** 그 사람 브리핑 항목: 주인은 프로필 선택(없으면 전역 설정대로), 그 밖은 허용 항목 안에서만(없으면 허용 항목 전부) */
export const briefOnly = (login: string, chosen: string[] | null | undefined): string[] | null =>
  login === ownerLogin() ? chosen ?? null : (chosen ?? OTHER_BRIEF).filter((k) => OTHER_BRIEF.includes(k));

export async function briefing(only?: string[] | null, scope: number[] | null = null, who: string = ownerLogin()) {
  const conf = briefConf();
  // 주인이 아닌 사람은 전역 설정(주인 것)과 상관없이 자기 항목만
  const on = (k: string) => (who === ownerLogin() ? conf.items[k] !== false : true) && (!only || only.includes(k));
  const t = today();
  const events = on("events") ? todayEvents() : [];
  const todos = on("todos") ? db.prepare("SELECT * FROM todos WHERE owner = ? AND done_at IS NULL AND (due IS NULL OR due <= ?) ORDER BY due IS NULL, due, id LIMIT 20").all(who, t) as { id: number; text: string; due: string | null }[] : [];
  const urgent = on("urgent") ? urgentUnread(5, scope, who) : [];
  const watchHits = on("watches") ? db.prepare("SELECT h.at, h.summary, w.name, w.url FROM watch_hits h JOIN watches w ON w.id = h.watch_id WHERE h.at >= ? ORDER BY h.id DESC LIMIT 8").all(new Date(Date.now() - 86_400_000).toISOString()) as { name: string }[] : [];
  const billSpikes = on("bills") ? bills().filter((b) => b.spike).slice(0, 5).map((b) => ({ service: b.service, last: b.last, avgPrev: b.avgPrev })) : [];
  const failures = on("failures") ? [
    ...(db.prepare("SELECT name AS what, last_error AS error FROM collector_runs WHERE last_error IS NOT NULL AND paused = 0").all() as { what: string; error: string }[]),
    ...(db.prepare("SELECT name AS what, last_error AS error FROM mail_accounts WHERE last_error IS NOT NULL").all() as { what: string; error: string }[]),
    ...(db.prepare("SELECT name AS what, last_error AS error FROM watches WHERE last_error IS NOT NULL AND enabled = 1").all() as { what: string; error: string }[]),
  ] : [];
  const overdue = todos.filter((x) => x.due && x.due < t).length;
  const lines = [
    `${events.length ? `오늘 일정 ${events.length}개(${events.slice(0, 2).map((e) => e.title).join(", ")}) · ` : ""}${on("todos") ? `할 일 ${todos.length}건${overdue ? `(밀린 것 ${overdue})` : ""}` : ""}`.replace(/^ · | · $/g, ""),
    [urgent.length && `급한 메일 ${urgent.length}통`, watchHits.length && `감시 알림 ${watchHits.length}건`, billSpikes.length && `청구 급증 ${billSpikes.length}곳`, failures.length && `수집 실패 ${failures.length}`].filter(Boolean).join(" · ") || "급한 일 없음",
  ].filter(Boolean);
  return { date: t, conf, lines, events, todos, urgent, watchHits, billSpikes, failures };
}

// ───────── 스케줄 (1분마다)
let lastTick = "";
export function startAssistScheduler() {
  const tick = async () => {
    const stamp = new Date().toISOString().slice(0, 16);
    if (stamp === lastTick) return;
    lastTick = stamp;
    // 브리핑: 정한 시각이 지났고 오늘 아직 안 보냈으면 한 번
    const c = briefConf();
    const hm = `${String(new Date().getHours()).padStart(2, "0")}:${String(new Date().getMinutes()).padStart(2, "0")}`;
    if (c.enabled && hm >= c.time && getSetting<string>("briefingSent", "") !== today()) {
      setSetting("briefingSent", today());
      const b = await briefing().catch(() => null);
      if (b) notify("brief", "아침 브리핑", b.lines.join("\n"), "/assistant", `brief-${today()}`);
    }
    // 할 일 알림
    for (const r of db.prepare("SELECT id, text, owner FROM todos WHERE done_at IS NULL AND reminded = 0 AND remind_at IS NOT NULL AND remind_at <= ?").all(now()) as { id: number; text: string; owner: string }[]) {
      db.prepare("UPDATE todos SET reminded = 1 WHERE id = ?").run(r.id);
      const mine = r.owner === ownerLogin();
      notify("todo", mine ? `할 일: ${r.text}` : `할 일(${r.owner.split("@")[0]}): ${r.text}`, undefined, `/assistant/todos#todo-${r.id}`, `todo-${r.id}`, r.owner);
    }
    // 감시: 주기가 된 것만, 한 번에 3개까지
    const due = (db.prepare("SELECT * FROM watches WHERE enabled = 1").all() as Watch[]).filter((w) => !w.last_check || Date.now() - Date.parse(w.last_check) >= w.interval_min * 60_000).slice(0, 3);
    for (const w of due) await runWatch(w);
  };
  setInterval(() => void tick().catch(() => {}), 60_000);
  setTimeout(() => void tick().catch(() => {}), 10_000);
}

// ───────── 라우트
export function registerAssist(app: FastifyInstance) {
  app.get("/api/briefing", async (req) => { const who = whoOf(req); return { ...(await briefing(briefOnly(who, profileOf(req)?.brief), mailScope(req), who)), allowed: who === ownerLogin() ? null : OTHER_BRIEF, chosen: briefOnly(who, profileOf(req)?.brief) }; });
  app.put<{ Body: Partial<BriefConf> }>("/api/briefing/config", async (req) => {
    const cur = briefConf();
    const next = { enabled: req.body.enabled ?? cur.enabled, time: req.body.time ?? cur.time, items: { ...cur.items, ...(req.body.items ?? {}) } };
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(next.time)) throw new HttpError(400, "시각은 07:30 처럼 적어 주세요.");
    setSetting("briefing", next);
    return next;
  });

  // 할 일
  app.get<{ Querystring: { all?: string } }>("/api/todos", async (req) => {
    const t = today();
    const rows = db.prepare(`SELECT * FROM todos WHERE owner = ? ${req.query.all ? "" : "AND (done_at IS NULL OR done_at >= ?)"} ORDER BY done_at IS NOT NULL, due IS NULL, due, id DESC LIMIT 500`).all(whoOf(req), ...(req.query.all ? [] : [new Date(Date.now() - 86_400_000).toISOString()])) as { due: string | null; done_at: string | null }[];
    // 자정 롤오버: 기한이 지난 미완료는 '밀림'으로 표시해 오늘 목록 위로 올린다
    return rows.map((r) => ({ ...r, overdue: !r.done_at && !!r.due && r.due < t }));
  });
  app.post<{ Body: { text: string; due?: string | null; remindAt?: string | null; source?: string; link?: string } }>("/api/todos", async (req) => {
    const text = req.body.text?.trim();
    if (!text) throw new HttpError(400, "할 일을 적어 주세요.");
    const r = db.prepare("INSERT INTO todos (text, due, remind_at, source, link, created_at, owner) VALUES (?, ?, ?, ?, ?, ?, ?)").run(text.slice(0, 500), req.body.due || null, req.body.remindAt || null, req.body.source ?? "직접", req.body.link ?? null, now(), whoOf(req));
    activity("task", `할 일 추가: ${text.slice(0, 60)}`, "/assistant/todos");
    return { id: Number(r.lastInsertRowid) };
  });
  app.patch<{ Params: { id: string }; Body: { text?: string; due?: string | null; remindAt?: string | null; done?: boolean } }>("/api/todos/:id", async (req) => {
    const id = Number(req.params.id);
    if (!db.prepare("SELECT 1 FROM todos WHERE id = ? AND owner = ?").get(id, whoOf(req))) throw new HttpError(404, "할 일을 찾을 수 없습니다.");
    const b = req.body;
    if (b.text !== undefined) db.prepare("UPDATE todos SET text = ? WHERE id = ?").run(b.text.trim(), id);
    if (b.due !== undefined) db.prepare("UPDATE todos SET due = ? WHERE id = ?").run(b.due || null, id);
    if (b.remindAt !== undefined) db.prepare("UPDATE todos SET remind_at = ?, reminded = 0 WHERE id = ?").run(b.remindAt || null, id);
    if (b.done !== undefined) db.prepare("UPDATE todos SET done_at = ? WHERE id = ?").run(b.done ? now() : null, id);
    return { ok: true };
  });
  app.delete<{ Params: { id: string } }>("/api/todos/:id", async (req) => {
    db.prepare("DELETE FROM todos WHERE id = ? AND owner = ?").run(Number(req.params.id), whoOf(req));
    return { ok: true };
  });

  // 감시
  app.get("/api/watches", async () => (db.prepare("SELECT id, name, url, mode, keywords, interval_min, enabled, last_check, last_error, created_at FROM watches ORDER BY id DESC").all() as { id: number }[])
    .map((w) => ({ ...w, hits: db.prepare("SELECT at, summary FROM watch_hits WHERE watch_id = ? ORDER BY id DESC LIMIT 5").all(w.id) })));
  app.post<{ Body: { name?: string; url: string; mode: "change" | "keyword"; keywords?: string; intervalMin?: number } }>("/api/watches", async (req) => {
    const url = checkUrl(String(req.body.url ?? "").trim());
    const mode = req.body.mode === "keyword" ? "keyword" : "change";
    if (mode === "keyword" && !req.body.keywords?.trim()) throw new HttpError(400, "찾을 키워드를 쉼표로 적어 주세요.");
    const interval = Math.max(30, Math.min(Number(req.body.intervalMin) || 360, 10080));
    const r = db.prepare("INSERT INTO watches (name, url, mode, keywords, interval_min, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(req.body.name?.trim() || new URL(url).hostname, url, mode, req.body.keywords?.trim() || null, interval, now());
    const w = db.prepare("SELECT * FROM watches WHERE id = ?").get(r.lastInsertRowid) as Watch;
    await runWatch(w); // 첫 확인은 기준점만 잡는다(알림 없음)
    return db.prepare("SELECT id, name, last_check, last_error FROM watches WHERE id = ?").get(w.id);
  });
  app.patch<{ Params: { id: string }; Body: { enabled?: boolean; intervalMin?: number; keywords?: string; name?: string } }>("/api/watches/:id", async (req) => {
    const id = Number(req.params.id);
    const b = req.body;
    if (b.enabled !== undefined) db.prepare("UPDATE watches SET enabled = ? WHERE id = ?").run(b.enabled ? 1 : 0, id);
    if (b.intervalMin !== undefined) db.prepare("UPDATE watches SET interval_min = ? WHERE id = ?").run(Math.max(30, Math.min(b.intervalMin, 10080)), id);
    if (b.keywords !== undefined) db.prepare("UPDATE watches SET keywords = ? WHERE id = ?").run(b.keywords.trim() || null, id);
    if (b.name !== undefined) db.prepare("UPDATE watches SET name = ? WHERE id = ?").run(b.name.trim(), id);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>("/api/watches/:id/check", async (req) => {
    const w = db.prepare("SELECT * FROM watches WHERE id = ?").get(Number(req.params.id)) as Watch | undefined;
    if (!w) throw new HttpError(404, "감시 항목을 찾을 수 없습니다.");
    const summary = await runWatch(w);
    const r = db.prepare("SELECT last_error FROM watches WHERE id = ?").get(w.id) as { last_error: string | null };
    return { changed: !!summary, summary, error: r.last_error };
  });
  app.delete<{ Params: { id: string } }>("/api/watches/:id", async (req) => {
    db.prepare("DELETE FROM watches WHERE id = ?").run(Number(req.params.id));
    return { ok: true };
  });

  // 읽기 전용 스위치
  app.get("/api/settings/read-only", async () => ({ mail: getSetting<{ mail?: boolean }>("readOnly", {}).mail === true }));
  app.put<{ Body: { mail?: boolean } }>("/api/settings/read-only", async (req) => {
    const mail = !!req.body.mail;
    setSetting("readOnly", { mail });
    activity("settings", `읽기 전용: 메일 ${mail ? "켬" : "끔"}`, "/settings#safety");
    return { mail };
  });
}
